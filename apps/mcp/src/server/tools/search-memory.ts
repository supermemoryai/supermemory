import { z } from "zod"
import type { MetadataEquality, RankedHit, SearchMode } from "../client"
import { RANKED_TOP_K } from "../client"
import { clipText } from "../format"
import { namespaceSchema, optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import {
	type SearchChunk,
	type SearchMemoryOutput,
	type SearchMemoryResult,
	searchMemoryOutputSchema,
} from "./output-schemas"
import {
	DONE_OFFSET,
	FAILED_OFFSET,
	decodeCursor,
	encodeCursor,
	isDone,
	rankPrefix,
	STALE_CURSOR,
	searchBinding,
} from "./search-continuation"
import {
	capResult,
	jsonByteLength,
	MAX_STRUCTURED_BYTES,
	textContent,
	type ToolDeps,
} from "./types"

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50
const MAX_NAMESPACES = 5
const NAMESPACE_CONCURRENCY = 3
const CHUNK_BYTES = 2_000
const MEMORY_BYTES = 1_000
const MIN_ITEM_BYTES = 300
const TITLE_BYTES = 120
const ITEM_OVERHEAD_BYTES = 160
const CURSOR_RESERVE = "x".repeat(400)
const ERROR_BYTES = 300
const FAILED_EARLIER =
	"Not searched again: this space failed earlier in this search."
const NO_ACCESS = "This connection does not have access to this space."
const TOO_MANY_SPACES = `Too many spaces: search at most ${MAX_NAMESPACES} in one call, counting namespace and namespaces together.`
const TOO_LARGE =
	"These search results are too large to return. Ask for a smaller limit or fewer spaces."

type Deps = Pick<
	ToolDeps,
	"server" | "resolveNamespace" | "getClient" | "errorResult" | "actor"
>
type Memory = SearchMemoryResult
type Chunk = SearchChunk
type Item = { memory: Memory } | { chunk: Chunk }

interface Group {
	namespace: string
	items: Item[]
	offset: number
	ranked?: RankedHit[]
	drifted?: boolean
	exhausted?: boolean
	skipped?: boolean
	failure?: unknown
	timing: number
}

interface SearchArgs {
	query: string
	searchMode?: SearchMode
	limit?: number
	cursor?: string
	filter?: MetadataEquality
	includeStructuredPassages?: boolean
}

export function register(deps: Deps) {
	const inputSchema = z.object({
		query: z
			.string()
			.max(1000, "Query exceeds maximum length")
			.describe("The question or phrase to search for"),
		searchMode: z
			.enum(["hybrid", "memories", "chunks"])
			.optional()
			.describe(
				'What to search: "hybrid" (default) for memories and document chunks together, "memories" for extracted memories only, or "chunks" for document passages only.',
			),
		limit: z
			.number()
			.int()
			.min(1)
			.max(MAX_LIMIT)
			.optional()
			.describe(
				`How many results to return from each space, up to ${MAX_LIMIT} (default ${DEFAULT_LIMIT}).`,
			),
		cursor: z
			.string()
			.min(1)
			.max(2000)
			.optional()
			.describe(
				"nextCursor from the previous search_memory result, to get the next results. Repeat the same query, searchMode, spaces and filter.",
			),
		filter: z
			.object({
				field: z
					.string()
					.min(1)
					.max(100)
					.describe("Document metadata key, such as title or author"),
				value: z
					.union([z.string().min(1).max(500), z.number(), z.boolean()])
					.describe("Value the key must equal"),
			})
			.optional()
			.describe(
				"Only search sources whose metadata field equals value, applied before ranking. Examples: {field: 'title', value: 'Affect Regulation Guide'}, {field: 'author', value: 'Jane Doe'}.",
			),
		namespace: optionalNamespaceSchema,
		namespaces: z
			.array(namespaceSchema)
			.min(1)
			.max(MAX_NAMESPACES)
			.optional()
			.describe(
				`Space keys to search in one call when the user names more than one space, at most ${MAX_NAMESPACES}. Resolve each with list_spaces. Use instead of namespace.`,
			),
		includeStructuredPassages: z
			.boolean()
			.optional()
			.describe(
				"Deprecated. Use searchMode or limit instead; those calls return chunks in structuredContent.",
			),
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"search_memory",
		{
			title: "Search Memories and Documents",
			description: `Search extracted memories and document chunks (passages) together in one space, including SuperRAG sources. Only results contain memory IDs for forget_memory. If a chunk has no matching memory ID and the user wants to forget a fact, use list_memories in the same space to look for it. Document IDs are for get_document, not forget_memory. Call get_profile for the space profile. Resolve a named space with list_spaces and pass namespace; otherwise use the active space. When the user names several spaces, pass their keys in namespaces instead: results come back grouped by space, and each space is a separate metered search. Set searchMode to "memories" or "chunks" to search only one kind, and limit (up to ${MAX_LIMIT} per space) for more results; results come from each space's top ${RANKED_TOP_K} matches and long ones are shortened, so read more of a source with get_document. When nextCursor is returned and the user wants more, call again with the same arguments plus cursor. Each continuation runs the search again, one more metered search per space that still has results, and the ranking can shift between calls: it is not stable paging. To scope a search to one book, pass the namespace that holds it, or pass filter on a document metadata field such as title or author; the filter applies before ranking.`,
			inputSchema,
			outputSchema: searchMemoryOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const explicit = namespaceArg(args)
				const requested =
					args.namespaces && explicit
						? [...args.namespaces, explicit]
						: (args.namespaces ?? [explicit])
				const namespaces = [
					...new Set(
						await Promise.all(
							requested.map((namespace) => deps.resolveNamespace(namespace)),
						),
					),
				]
				if (namespaces.length > MAX_NAMESPACES) throw new Error(TOO_MANY_SPACES)
				const ranked =
					args.searchMode !== undefined ||
					args.limit !== undefined ||
					args.cursor !== undefined ||
					args.filter !== undefined ||
					args.namespaces !== undefined
				if (!ranked) {
					return await searchOne(deps, args, namespaces[0] as string)
				}
				return await searchRanked(
					deps,
					args,
					namespaces,
					args.namespaces !== undefined,
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}

// Calls without any of the newer inputs keep the released output shape, which clients holding an old tool list validate strictly.
async function searchOne(deps: Deps, args: SearchArgs, namespace: string) {
	const client = deps.getClient(namespace)
	const { results, passages, timing } = await client.search(args.query)

	const render = (items: Item[]) => {
		const memories = memoriesOf(items)
		const chunks = chunksOf(items)
		const parts = [...memoryLines("##", memories), ...chunkLines("##", chunks)]
		if (parts.length === 0)
			parts.push("No matching memories or document passages found.")
		const structuredContent: SearchMemoryOutput = withLegacyNamespace({
			query: args.query,
			namespace,
			results: memories,
			...(args.includeStructuredPassages && { passages: chunks }),
			total: memories.length,
			timing,
		})
		return { content: [textContent(parts.join("\n"))], structuredContent }
	}

	const items: Item[] = Array.from(
		{ length: Math.max(results.length, passages.length) },
		(_, i) => {
			const memory = results[i]
			const chunk = passages[i]
			return [...(memory ? [{ memory }] : []), ...(chunk ? [{ chunk }] : [])]
		},
	).flat()
	const result = render(items)
	if (capResult(result, TOO_LARGE) === result) return result
	const found = { namespace, items, offset: 0, timing }
	const [shown] = pack(
		[found],
		([group]) => render(group?.items ?? []).structuredContent,
		args.includeStructuredPassages ? 2 : 1,
	)
	const packed = render(shown?.items ?? [])
	if ((shown?.items.length ?? 0) < items.length) {
		packed.content = [
			textContent(
				`${packed.content[0]?.text}\n\nMore results matched but did not fit in this response. Pass limit for ranked results with nextCursor.`,
			),
		]
	}
	return capResult(packed, TOO_LARGE)
}

async function searchRanked(
	deps: Deps,
	args: SearchArgs,
	namespaces: string[],
	grouped: boolean,
) {
	const searchMode = args.searchMode ?? "hybrid"
	const cursorOrder = [...namespaces].sort()
	const binding = await searchBinding([
		deps.actor.organizationId,
		deps.actor.userId,
		grouped ? cursorOrder : namespaces[0],
		args.query,
		searchMode,
		args.filter ?? null,
	])
	const decoded = args.cursor
		? decodeCursor(args.cursor, binding, MAX_LIMIT, grouped)
		: undefined
	if (decoded && decoded.offsets.length !== namespaces.length) {
		throw new Error(STALE_CURSOR)
	}
	const previous = decoded && {
		limit: decoded.limit,
		offsets: reorder(decoded.offsets, cursorOrder, namespaces),
		prefixes: reorder(decoded.prefixes, cursorOrder, namespaces),
	}
	const limit = args.limit ?? previous?.limit ?? DEFAULT_LIMIT

	const groups = await mapBounded(
		namespaces,
		NAMESPACE_CONCURRENCY,
		async (namespace, index): Promise<Group> => {
			const offset = previous?.offsets[index] ?? 0
			const empty = { namespace, items: [], offset, timing: 0 }
			if (offset === FAILED_OFFSET)
				return { ...empty, skipped: true, failure: new Error(FAILED_EARLIER) }
			if (isDone(offset)) return { ...empty, exhausted: true }
			const client = deps.getClient(namespace)
			try {
				const found = await client.searchRanked(
					args.query,
					searchMode,
					args.filter,
				)
				const drifted =
					previous !== undefined &&
					(await rankPrefix(
						found.hits.slice(0, offset).map((hit) => hit.id),
					)) !== previous.prefixes[index]
				return {
					...empty,
					ranked: found.hits,
					drifted,
					timing: found.timing,
					items: found.hits
						.slice(offset, offset + limit)
						.map((hit, i) => toItem(hit, offset + i + 1)),
				}
			} catch (failure) {
				return { ...empty, failure }
			}
		},
	)

	const attempted = groups.filter((group) => !group.exhausted && !group.skipped)
	const failed = attempted.filter((group) => group.failure !== undefined)
	if (!grouped && failed[0]) throw failed[0].failure
	if (failed.length === attempted.length) {
		throw new Error(
			`Search failed in every space. ${failed.map((group) => `${group.namespace}: ${failureText(group.failure)}`).join(" ")}`,
		)
	}

	const rankingChanged = groups.some((group) => group.drifted)
	const view = (shown: Group[], nextCursor: string | null) =>
		!grouped
			? singleView(args, shown[0] as Group, nextCursor, rankingChanged)
			: manyView(args.query, groups, shown, nextCursor, rankingChanged)
	const shown = pack(
		groups,
		(candidate) => view(candidate, CURSOR_RESERVE),
		!grouped && args.includeStructuredPassages ? 2 : 1,
	)

	const offsets = groups.map((group, index) => {
		if (group.failure !== undefined)
			return !group.skipped && isRetryable(group.failure)
				? group.offset
				: FAILED_OFFSET
		if (!group.ranked) return DONE_OFFSET
		const next = group.offset + (shown[index]?.items.length ?? 0)
		return next >= group.ranked.length ? DONE_OFFSET : next
	})
	const prefixes = await Promise.all(
		groups.map((group, index) => {
			const offset = offsets[index] ?? DONE_OFFSET
			if (isDone(offset)) return ""
			if (!group.ranked) return previous?.prefixes[index] ?? rankPrefix([])
			return rankPrefix(group.ranked.slice(0, offset).map((hit) => hit.id))
		}),
	)
	const nextCursor = encodeCursor(
		{
			binding,
			limit,
			offsets: reorder(offsets, namespaces, cursorOrder),
			prefixes: reorder(prefixes, namespaces, cursorOrder),
		},
		grouped,
	)

	const structuredContent = view(shown, nextCursor)
	const text = [
		...(!grouped
			? groupLines("##", groups[0] as Group, shown[0] as Group, searchMode)
			: groups.flatMap((group, index) => [
					`## Space: ${group.namespace}`,
					...groupLines("###", group, shown[index] as Group, searchMode),
				])),
		...continuationLines(nextCursor, rankingChanged, grouped),
	].join("\n")

	return capResult(
		{ content: [textContent(text)], structuredContent },
		TOO_LARGE,
	)
}

// Cursors keep spaces sorted, so a continuation may name the same spaces in another order.
function reorder<T>(values: T[], from: string[], to: string[]): T[] {
	return to.map((namespace) => values[from.indexOf(namespace)] as T)
}

function toItem(hit: RankedHit, rank: number): Item {
	if (hit.kind === "memory") {
		return {
			memory: {
				id: hit.id,
				text: hit.text,
				similarity: hit.similarity,
				...(hit.documentId && { documentId: hit.documentId }),
				rank,
			},
		}
	}
	return {
		chunk: {
			text: hit.text,
			similarity: hit.similarity,
			documentId: hit.documentId,
			title: hit.title,
			rank,
		},
	}
}

function memoriesOf(items: Item[]): Memory[] {
	return items.flatMap((item) => ("memory" in item ? [item.memory] : []))
}

function chunksOf(items: Item[]): Chunk[] {
	return items.flatMap((item) => ("chunk" in item ? [item.chunk] : []))
}

function singleView(
	args: SearchArgs,
	group: Group,
	nextCursor: string | null,
	rankingChanged: boolean,
): SearchMemoryOutput {
	const memories = memoriesOf(group.items)
	const chunks = chunksOf(group.items)
	return withLegacyNamespace({
		query: args.query,
		namespace: group.namespace,
		results: memories,
		chunks,
		...(args.includeStructuredPassages && { passages: chunks }),
		total: memories.length,
		timing: group.timing,
		matched: group.ranked?.length ?? 0,
		nextCursor,
		...(rankingChanged && { rankingChanged }),
	})
}

function manyView(
	query: string,
	groups: Group[],
	shown: Group[],
	nextCursor: string | null,
	rankingChanged: boolean,
): SearchMemoryOutput {
	return {
		query,
		groups: shown.map((group, index) => {
			const found = groups[index] as Group
			const memories = memoriesOf(group.items)
			return {
				namespace: group.namespace,
				results: memories,
				chunks: chunksOf(group.items),
				total: memories.length,
				...(found.ranked && { matched: found.ranked.length }),
				...(found.exhausted && { exhausted: true }),
				...(found.failure !== undefined && {
					error: failureText(found.failure),
				}),
			}
		}),
		timing: Math.max(...groups.map((group) => group.timing)),
		nextCursor,
		...(rankingChanged && { rankingChanged }),
	}
}

// Shortens items to an even share of the budget, then keeps them in rank order, round-robin across spaces, until the next would not fit.
function pack(
	groups: Group[],
	view: (shown: Group[]) => unknown,
	chunkCopies = 1,
): Group[] {
	const count = groups.reduce(
		(sum, group) =>
			sum +
			group.items.reduce(
				(weight, item) => weight + ("chunk" in item ? chunkCopies : 1),
				0,
			),
		0,
	)
	const share =
		Math.floor(MAX_STRUCTURED_BYTES / Math.max(count, 1)) - ITEM_OVERHEAD_BYTES
	const cap = (max: number) => Math.min(max, Math.max(MIN_ITEM_BYTES, share))
	const shown: Group[] = groups.map((group) => ({ ...group, items: [] }))
	const queue: { list: Item[]; item: Item }[] = []
	const rounds = Math.max(0, ...groups.map((group) => group.items.length))
	for (let round = 0; round < rounds; round++) {
		groups.forEach((group, index) => {
			const item = group.items[round]
			if (!item) return
			queue.push({ list: (shown[index] as Group).items, item: clip(item, cap) })
		})
	}

	for (const { list, item } of queue) {
		list.push(item)
		if (jsonByteLength(view(shown)) > MAX_STRUCTURED_BYTES) {
			list.pop()
			break
		}
	}
	return shown
}

function clip(item: Item, cap: (max: number) => number): Item {
	if ("memory" in item) {
		return {
			memory: {
				...item.memory,
				text: clipText(item.memory.text, cap(MEMORY_BYTES)),
			},
		}
	}
	return {
		chunk: {
			...item.chunk,
			text: clipText(item.chunk.text, cap(CHUNK_BYTES)),
			title: item.chunk.title && clipText(item.chunk.title, TITLE_BYTES),
		},
	}
}

async function mapBounded<T, R>(
	items: T[],
	concurrency: number,
	run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results: R[] = new Array(items.length)
	let next = 0
	const worker = async () => {
		while (next < items.length) {
			const index = next++
			results[index] = await run(items[index] as T, index)
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(concurrency, items.length) }, worker),
	)
	return results
}

// A refused space gets the same answer whether or not it exists.
function failureText(failure: unknown): string {
	if (failure instanceof Error && Reflect.get(failure, "status") === 403)
		return NO_ACCESS
	return clipText(
		failure instanceof Error ? failure.message : String(failure),
		ERROR_BYTES,
	)
}

function isRetryable(failure: unknown): boolean {
	const status =
		failure instanceof Error ? Reflect.get(failure, "status") : undefined
	return typeof status !== "number" || status === 429 || status >= 500
}

function rankLabel(rank: number | undefined): string {
	return rank === undefined ? "" : `#${rank} `
}

function memoryLines(heading: string, memories: Memory[]): string[] {
	if (memories.length === 0) return []
	return [
		`${heading} Matching memories`,
		...memories.map((memory) => {
			const similarity = (memory.similarity * 100).toFixed(0)
			const source = memory.documentId
				? ` (document: ${memory.documentId})`
				: ""
			return `- ${rankLabel(memory.rank)}${memory.id} [${similarity}%] ${memory.text}${source}`
		}),
	]
}

function chunkLines(heading: string, chunks: Chunk[]): string[] {
	if (chunks.length === 0) return []
	return [
		`${heading} Matching document passages`,
		...chunks.map((chunk) => {
			const source = [
				chunk.title,
				chunk.documentId && `document: ${chunk.documentId}`,
			]
				.filter(Boolean)
				.join("; ")
			return `- ${rankLabel(chunk.rank)}[${(chunk.similarity * 100).toFixed(0)}%] ${chunk.text}${source ? ` (${source})` : ""}`
		}),
	]
}

function groupLines(
	heading: string,
	found: Group,
	shown: Group,
	searchMode: SearchMode,
): string[] {
	if (found.failure !== undefined)
		return [`Search failed: ${failureText(found.failure)}`]
	if (found.exhausted)
		return ["No more results here; this space was not searched again."]
	const memories = memoriesOf(shown.items)
	const chunks = chunksOf(shown.items)
	const lines = [
		...memoryLines(heading, memories),
		...chunkLines(heading, chunks),
	]
	if (lines.length > 0) {
		const ranks = shown.items.map((item) =>
			"memory" in item ? item.memory.rank : item.chunk.rank,
		)
		lines.push(
			`Showing ranks ${ranks[0]}-${ranks.at(-1)} of ${found.ranked?.length ?? 0} matches.`,
		)
		return lines
	}
	if (found.items.length > 0)
		return ["More results matched here but did not fit in this response."]
	if (found.offset > 0) return ["No more matching results."]
	return [
		searchMode === "memories"
			? "No matching memories found."
			: searchMode === "chunks"
				? "No matching document passages found."
				: "No matching memories or document passages found.",
	]
}

function continuationLines(
	nextCursor: string | null,
	rankingChanged: boolean,
	several: boolean,
): string[] {
	const lines: string[] = []
	if (rankingChanged)
		lines.push(
			"",
			"Note: results shown before have moved in the ranking since the previous call, so results may repeat or be skipped.",
		)
	if (nextCursor)
		lines.push(
			"",
			`More results remain. To see them, call search_memory again with the same query, searchMode, ${several ? "namespaces" : "namespace"} and filter, plus cursor: "${nextCursor}". That runs the search again as ${several ? "one more metered search for each space searched again" : "another metered search"}, and the ranking can shift in between.`,
		)
	return lines
}
