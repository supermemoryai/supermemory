import { z } from "zod"
import type { MetadataEquality, RankedPassage } from "../client"
import { PASSAGE_TOP_K } from "../client"
import { clipText } from "../format"
import { namespaceSchema, optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import {
	type SearchMemoryOutput,
	type SearchMemoryResult,
	type SearchPassage,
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

const DEFAULT_PASSAGES = 5
const MAX_PASSAGES = 50
const MAX_NAMESPACES = 5
const NAMESPACE_CONCURRENCY = 3
const PASSAGE_BYTES = 2_000
const MEMORY_BYTES = 1_000
const MIN_ITEM_BYTES = 300
const TITLE_BYTES = 120
const ITEM_OVERHEAD_BYTES = 160
const CURSOR_RESERVE = "x".repeat(400)
const ERROR_BYTES = 300
const FAILED_EARLIER =
	"Not searched again: this space failed earlier in this search."
const TOO_LARGE =
	"These search results are too large to return. Ask for fewer passages or fewer spaces."

type Deps = Pick<
	ToolDeps,
	"server" | "resolveNamespace" | "getClient" | "errorResult" | "actor"
>
type Memory = SearchMemoryResult
type Passage = SearchPassage

interface Group {
	namespace: string
	memories: Memory[]
	passages: Passage[]
	offset: number
	ranked?: RankedPassage[]
	drifted?: boolean
	exhausted?: boolean
	skipped?: boolean
	failure?: unknown
	timing: number
}

interface SearchArgs {
	query: string
	passageLimit?: number
	cursor?: string
	filter?: MetadataEquality
	documentId?: string
}

export function register(deps: Deps) {
	const inputSchema = z.object({
		query: z
			.string()
			.max(1000, "Query exceeds maximum length")
			.describe("The question or phrase to search for"),
		includeStructuredPassages: z
			.boolean()
			.optional()
			.describe(
				"Set true to also return document passages in structuredContent.passages. The text response always includes matching passages.",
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
		passageLimit: z
			.number()
			.int()
			.min(1)
			.max(MAX_PASSAGES)
			.optional()
			.describe(
				`How many document passages to return from each space, up to ${MAX_PASSAGES} (default ${DEFAULT_PASSAGES}). Returns passages only, no memories.`,
			),
		cursor: z
			.string()
			.min(1)
			.max(2000)
			.optional()
			.describe(
				"nextCursor from the previous search_memory result, to get the next passages. Repeat the same query, spaces, filter and documentId.",
			),
		filter: z
			.object({
				field: z
					.string()
					.min(1)
					.max(100)
					.describe("Document metadata key, such as author"),
				value: z
					.union([z.string().min(1).max(500), z.number(), z.boolean()])
					.describe("Value the key must equal"),
			})
			.optional()
			.describe(
				"Only search sources whose metadata field equals value, applied before ranking. Example: {field: 'author', value: 'Jane Doe'}.",
			),
		documentId: z
			.string()
			.min(1)
			.max(255)
			.optional()
			.describe(
				"Only search the passages of this one document, applied before ranking. Use a document ID from list_documents or a search result. Returns passages only.",
			),
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"search_memory",
		{
			title: "Search Memories and Documents",
			description: `Search extracted memories and document passages together in one space, including SuperRAG sources. Only results contain memory IDs for forget_memory. If a passage has no matching memory ID and the user wants to forget a fact, use list_memories in the same space to look for it. Document IDs are for get_document, not forget_memory. Call get_profile for the space profile. Resolve a named space with list_spaces and pass namespace; otherwise use the active space. When the user names several spaces, pass their keys in namespaces instead: results come back grouped by space, and each space is a separate metered search. For more passages, set passageLimit (up to ${MAX_PASSAGES} per space); passages come from each space's top ${PASSAGE_TOP_K} matches and long ones are shortened, so read more of the source with get_document. When nextCursor is returned and the user wants more, call again with the same arguments plus cursor. Each continuation runs the search again, one more metered search per space that still has passages, and the ranking can shift between calls: it is not stable paging. To search only one book, pass documentId; to search one author or other tagged sources, pass filter on document metadata.`,
			inputSchema,
			outputSchema: searchMemoryOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const explicit = namespaceArg(args)
				if (args.namespaces && explicit) {
					throw new Error("Pass either namespace or namespaces, not both.")
				}
				const namespaces = args.namespaces
					? [
							...new Set(
								await Promise.all(
									args.namespaces.map((namespace) =>
										deps.resolveNamespace(namespace),
									),
								),
							),
						]
					: [await deps.resolveNamespace(explicit)]
				const passageMode =
					args.passageLimit !== undefined ||
					args.cursor !== undefined ||
					args.documentId !== undefined
				if (!passageMode && !args.namespaces) {
					return await searchOne(deps, args, namespaces[0] as string)
				}
				return await searchMany(
					deps,
					args,
					namespaces,
					passageMode,
					args.namespaces !== undefined,
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}

async function searchOne(
	deps: Deps,
	args: SearchArgs & { includeStructuredPassages?: boolean },
	namespace: string,
) {
	const client = deps.getClient(namespace)
	const { results, passages, timing } = await client.search(
		args.query,
		"hybrid",
		undefined,
		args.filter,
	)

	const render = (memories: Memory[], shown: Passage[]) => {
		const parts = [...memoryLines("##", memories), ...passageLines("##", shown)]
		if (parts.length === 0)
			parts.push("No matching memories or document passages found.")
		const structuredContent: SearchMemoryOutput = withLegacyNamespace({
			query: args.query,
			namespace,
			results: memories,
			...(args.includeStructuredPassages && { passages: shown }),
			total: memories.length,
			timing,
		})
		return { content: [textContent(parts.join("\n"))], structuredContent }
	}

	const result = render(results, passages)
	if (capResult(result, TOO_LARGE) === result) return result
	const found = { namespace, memories: results, passages, offset: 0, timing }
	const [shown] = pack(
		[found],
		([group]) =>
			render(group?.memories ?? [], group?.passages ?? []).structuredContent,
	)
	return capResult(
		render(shown?.memories ?? [], shown?.passages ?? []),
		TOO_LARGE,
	)
}

async function searchMany(
	deps: Deps,
	args: SearchArgs,
	namespaces: string[],
	passageMode: boolean,
	grouped: boolean,
) {
	const binding = await searchBinding([
		deps.actor.organizationId,
		deps.actor.userId,
		namespaces,
		args.query,
		args.filter ?? null,
		args.documentId ?? null,
	])
	const previous = args.cursor
		? decodeCursor(args.cursor, binding, MAX_PASSAGES)
		: undefined
	if (previous && previous.offsets.length !== namespaces.length) {
		throw new Error(STALE_CURSOR)
	}
	const limit = args.passageLimit ?? previous?.limit ?? DEFAULT_PASSAGES

	const groups = await mapBounded(
		namespaces,
		NAMESPACE_CONCURRENCY,
		async (namespace, index): Promise<Group> => {
			const offset = previous?.offsets[index] ?? 0
			const empty = { namespace, memories: [], passages: [], offset, timing: 0 }
			if (offset === FAILED_OFFSET)
				return { ...empty, skipped: true, failure: new Error(FAILED_EARLIER) }
			if (isDone(offset)) return { ...empty, exhausted: true }
			const client = deps.getClient(namespace)
			try {
				if (!passageMode) {
					const found = await client.search(
						args.query,
						"hybrid",
						undefined,
						args.filter,
					)
					return {
						...empty,
						memories: found.results,
						passages: found.passages,
						timing: found.timing,
					}
				}
				const found = await client.searchPassages(args.query, {
					filter: args.filter,
					documentId: args.documentId,
				})
				const drifted =
					previous !== undefined &&
					(await rankPrefix(
						found.passages.slice(0, offset).map((passage) => passage.id),
					)) !== previous.prefixes[index]
				return {
					...empty,
					ranked: found.passages,
					drifted,
					timing: found.timing,
					passages: found.passages
						.slice(offset, offset + limit)
						.map(({ text, similarity, documentId, title }, i) => ({
							text,
							similarity,
							documentId,
							title,
							rank: offset + i + 1,
						})),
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
	const view = (shown: Group[], nextCursor: string | null | undefined) =>
		!grouped
			? singleView(args.query, shown[0] as Group, nextCursor, rankingChanged)
			: manyView(args.query, groups, shown, nextCursor, rankingChanged)
	const shown = pack(groups, (candidate) =>
		view(candidate, passageMode ? CURSOR_RESERVE : undefined),
	)

	let nextCursor: string | null | undefined
	if (passageMode) {
		const offsets = groups.map((group, index) => {
			if (group.failure !== undefined)
				return !group.skipped && isRetryable(group.failure)
					? group.offset
					: FAILED_OFFSET
			if (!group.ranked) return DONE_OFFSET
			const next = group.offset + (shown[index]?.passages.length ?? 0)
			return next >= group.ranked.length ? DONE_OFFSET : next
		})
		const prefixes = await Promise.all(
			groups.map((group, index) => {
				const offset = offsets[index] ?? DONE_OFFSET
				if (isDone(offset)) return ""
				if (!group.ranked) return previous?.prefixes[index] ?? rankPrefix([])
				return rankPrefix(
					group.ranked.slice(0, offset).map((passage) => passage.id),
				)
			}),
		)
		nextCursor = encodeCursor({ binding, limit, offsets, prefixes })
	}

	const structuredContent = view(shown, nextCursor)
	const text = [
		...(!grouped
			? groupLines("##", groups[0] as Group, shown[0] as Group, passageMode)
			: groups.flatMap((group, index) => [
					`## Space: ${group.namespace}`,
					...groupLines("###", group, shown[index] as Group, passageMode),
				])),
		...continuationLines(nextCursor, rankingChanged, grouped),
	].join("\n")

	return capResult(
		{ content: [textContent(text)], structuredContent },
		TOO_LARGE,
	)
}

function singleView(
	query: string,
	group: Group,
	nextCursor: string | null | undefined,
	rankingChanged: boolean,
): SearchMemoryOutput {
	return withLegacyNamespace({
		query,
		namespace: group.namespace,
		results: group.memories,
		passages: group.passages,
		total: group.memories.length,
		timing: group.timing,
		...(group.ranked && { matched: group.ranked.length }),
		...(nextCursor !== undefined && { nextCursor }),
		...(rankingChanged && { rankingChanged }),
	})
}

function manyView(
	query: string,
	groups: Group[],
	shown: Group[],
	nextCursor: string | null | undefined,
	rankingChanged: boolean,
): SearchMemoryOutput {
	return {
		query,
		groups: shown.map((group, index) => {
			const found = groups[index] as Group
			const omitted = found.ranked
				? 0
				: found.memories.length +
					found.passages.length -
					group.memories.length -
					group.passages.length
			return {
				namespace: group.namespace,
				results: group.memories,
				passages: group.passages,
				total: group.memories.length,
				...(found.ranked && { matched: found.ranked.length }),
				...(omitted > 0 && { omitted }),
				...(found.exhausted && { exhausted: true }),
				...(found.failure !== undefined && {
					error: failureText(found.failure),
				}),
			}
		}),
		timing: Math.max(...groups.map((group) => group.timing)),
		...(nextCursor !== undefined && { nextCursor }),
		...(rankingChanged && { rankingChanged }),
	}
}

// Shortens items to an even share of the budget, then keeps them in rank order, round-robin across spaces, until the next would not fit.
function pack(groups: Group[], view: (shown: Group[]) => unknown): Group[] {
	const count = groups.reduce(
		(sum, group) => sum + group.memories.length + group.passages.length,
		0,
	)
	const share =
		Math.floor(MAX_STRUCTURED_BYTES / Math.max(count, 1)) - ITEM_OVERHEAD_BYTES
	const cap = (max: number) => Math.min(max, Math.max(MIN_ITEM_BYTES, share))
	const shown: Group[] = groups.map((group) => ({
		...group,
		memories: [],
		passages: [],
	}))
	const queue: { list: unknown[]; item: unknown }[] = []
	const rounds = Math.max(
		0,
		...groups.map((group) =>
			Math.max(group.memories.length, group.passages.length),
		),
	)
	for (let round = 0; round < rounds; round++) {
		groups.forEach((group, index) => {
			const target = shown[index] as Group
			const memory = group.memories[round]
			if (memory)
				queue.push({
					list: target.memories,
					item: { ...memory, text: clipText(memory.text, cap(MEMORY_BYTES)) },
				})
			const passage = group.passages[round]
			if (passage)
				queue.push({
					list: target.passages,
					item: {
						...passage,
						text: clipText(passage.text, cap(PASSAGE_BYTES)),
						title: passage.title && clipText(passage.title, TITLE_BYTES),
					},
				})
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

function failureText(failure: unknown): string {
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

function memoryLines(heading: string, memories: Memory[]): string[] {
	if (memories.length === 0) return []
	return [
		`${heading} Matching memories`,
		...memories.map((memory) => {
			const similarity = (memory.similarity * 100).toFixed(0)
			const source = memory.documentId
				? ` (document: ${memory.documentId})`
				: ""
			return `- ${memory.id} [${similarity}%] ${memory.text}${source}`
		}),
	]
}

function passageLines(
	heading: string,
	passages: Passage[],
	matched?: number,
): string[] {
	if (passages.length === 0) return []
	const first = passages[0]?.rank
	const last = passages.at(-1)?.rank
	const window =
		first !== undefined && matched !== undefined
			? ` (ranks ${first}-${last} of ${matched} matches)`
			: ""
	return [
		`${heading} Matching document passages${window}`,
		...passages.map((passage) => {
			const source = [
				passage.title,
				passage.documentId && `document: ${passage.documentId}`,
			]
				.filter(Boolean)
				.join("; ")
			const rank = passage.rank === undefined ? "" : `#${passage.rank} `
			return `- ${rank}[${(passage.similarity * 100).toFixed(0)}%] ${passage.text}${source ? ` (${source})` : ""}`
		}),
	]
}

function groupLines(
	heading: string,
	found: Group,
	shown: Group,
	passageMode: boolean,
): string[] {
	if (found.failure !== undefined)
		return [`Search failed: ${failureText(found.failure)}`]
	if (found.exhausted)
		return ["No more passages here; this space was not searched again."]
	const lines = [
		...memoryLines(heading, shown.memories),
		...passageLines(heading, shown.passages, found.ranked?.length),
	]
	const omitted =
		found.memories.length +
		found.passages.length -
		shown.memories.length -
		shown.passages.length
	if (!passageMode && omitted > 0)
		lines.push(
			`${omitted} more results left out to fit the response; search fewer spaces to see them.`,
		)
	if (lines.length > 0) return lines
	if (passageMode && found.passages.length > 0)
		return ["More passages matched here but did not fit in this response."]
	if (passageMode && found.offset > 0) return ["No more matching passages."]
	return [
		passageMode
			? "No matching document passages found."
			: "No matching memories or document passages found.",
	]
}

function continuationLines(
	nextCursor: string | null | undefined,
	rankingChanged: boolean,
	several: boolean,
): string[] {
	const lines: string[] = []
	if (rankingChanged)
		lines.push(
			"",
			"Note: passages shown before have moved in the ranking since the previous call, so passages may repeat or be skipped.",
		)
	if (nextCursor)
		lines.push(
			"",
			`More passages remain. To see them, call search_memory again with the same query, ${several ? "namespaces" : "space"}, filter and documentId, plus cursor: "${nextCursor}". That runs the search again as another metered search, and the ranking can shift in between.`,
		)
	return lines
}
