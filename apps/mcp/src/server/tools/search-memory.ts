import { z } from "zod"
import type { MetadataEquality, RankedHit, SearchMode } from "../client"
import { RANKED_TOP_K } from "../client"
import { clipText } from "../format"
import { optionalNamespaceSchema } from "../namespace"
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
	decodeCursor,
	encodeCursor,
	rankPrefix,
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
const CHUNK_BYTES = 2_000
const MEMORY_BYTES = 1_000
const MIN_ITEM_BYTES = 300
const TITLE_BYTES = 120
const ITEM_OVERHEAD_BYTES = 160
const CURSOR_RESERVE = "x".repeat(400)
const TOO_LARGE =
	"These search results are too large to return. Ask for a smaller limit."

type Deps = Pick<
	ToolDeps,
	"server" | "resolveNamespace" | "getClient" | "errorResult" | "actor"
>
type Memory = SearchMemoryResult
type Chunk = SearchChunk
type Item = { memory: Memory } | { chunk: Chunk }

interface SearchArgs {
	query: string
	searchMode?: SearchMode
	limit?: number
	cursor?: string
	filter?: MetadataEquality
	includeStructuredPassages?: boolean
}

// Loose input so a scope argument this tool does not take, such as namespaces, fails instead of searching the active space.
export function register(deps: Deps) {
	const inputSchema = z.looseObject({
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
				`How many results to return, up to ${MAX_LIMIT} (default ${DEFAULT_LIMIT}).`,
			),
		cursor: z
			.string()
			.min(1)
			.max(2000)
			.optional()
			.describe(
				"nextCursor from the previous search_memory result, to get the next results. Repeat the same query, searchMode, namespace and filter.",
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
		includeStructuredPassages: z
			.boolean()
			.optional()
			.describe(
				"Deprecated. Use searchMode or limit instead; those calls always return chunks in structuredContent.",
			),
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"search_memory",
		{
			title: "Search Memories and Documents",
			description: `Search extracted memories and document chunks (passages) together in one space, including SuperRAG sources. Only results contain memory IDs for forget_memory. If a chunk has no matching memory ID and the user wants to forget a fact, use list_memories in the same space to look for it. Document IDs are for get_document, not forget_memory. Call get_profile for the space profile. Resolve a named space with list_spaces and pass namespace; otherwise use the active space. Each call searches one space: when the user names several spaces, call search_memory once per space, in parallel if you can. Set searchMode to "memories" or "chunks" to search only one kind, and limit (up to ${MAX_LIMIT}) for more results; results come from the top ${RANKED_TOP_K} matches and long ones are shortened, so read more of a source with get_document. When nextCursor is returned and the user wants more, call again with the same arguments plus cursor. Each continuation runs the search again as another metered search, and the ranking can shift between calls: it is not stable paging. To scope a search to one book, pass the namespace that holds it, or pass filter on a document metadata field such as title or author; the filter applies before ranking.`,
			inputSchema,
			outputSchema: searchMemoryOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				if (args.namespaces !== undefined) {
					throw new Error(
						"search_memory searches one space per call. Pass namespace, and call search_memory once for each space.",
					)
				}
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const ranked =
					args.searchMode !== undefined ||
					args.limit !== undefined ||
					args.cursor !== undefined ||
					args.filter !== undefined
				return ranked
					? await searchRanked(deps, args, namespace)
					: await searchOne(deps, args, namespace)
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
			...(args.includeStructuredPassages && { chunks, passages: chunks }),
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
	const shown = pack(
		items,
		(candidate) => render(candidate).structuredContent,
		args.includeStructuredPassages ? 2 : 1,
	)
	const packed = render(shown)
	if (shown.length < items.length) {
		packed.content = [
			textContent(
				`${packed.content[0]?.text}\n\nMore results matched but did not fit in this response. Pass limit for ranked results with nextCursor.`,
			),
		]
	}
	return capResult(packed, TOO_LARGE)
}

async function searchRanked(deps: Deps, args: SearchArgs, namespace: string) {
	const searchMode = args.searchMode ?? "hybrid"
	const binding = await searchBinding([
		deps.actor.organizationId,
		deps.actor.userId,
		namespace,
		args.query,
		searchMode,
		args.filter ?? null,
	])
	const previous = args.cursor
		? decodeCursor(args.cursor, binding, MAX_LIMIT)
		: undefined
	const limit = args.limit ?? previous?.limit ?? DEFAULT_LIMIT
	const offset = previous?.offset ?? 0

	const { hits, timing } = await deps
		.getClient(namespace)
		.searchRanked(args.query, searchMode, args.filter)
	const rankingChanged =
		previous !== undefined &&
		(await rankPrefix(hits.slice(0, offset).map((hit) => hit.id))) !==
			previous.prefix
	const items = hits
		.slice(offset, offset + limit)
		.map((hit, i) => toItem(hit, offset + i + 1))

	const view = (shown: Item[], nextCursor: string | null) => {
		const memories = memoriesOf(shown)
		const chunks = chunksOf(shown)
		return withLegacyNamespace({
			query: args.query,
			namespace,
			results: memories,
			chunks,
			...(args.includeStructuredPassages && { passages: chunks }),
			total: memories.length,
			timing,
			matched: hits.length,
			nextCursor,
			...(rankingChanged && { rankingChanged }),
		}) satisfies SearchMemoryOutput
	}
	const shown = pack(
		items,
		(candidate) => view(candidate, CURSOR_RESERVE),
		args.includeStructuredPassages ? 2 : 1,
	)

	const next = offset + shown.length
	const nextCursor =
		shown.length === 0 || next >= hits.length
			? null
			: encodeCursor({
					binding,
					limit,
					offset: next,
					prefix: await rankPrefix(hits.slice(0, next).map((hit) => hit.id)),
				})

	const text = [
		...resultLines(shown, hits.length, offset, items.length, searchMode),
		...continuationLines(nextCursor, rankingChanged),
	].join("\n")
	return capResult(
		{
			content: [textContent(text)],
			structuredContent: view(shown, nextCursor),
		},
		TOO_LARGE,
	)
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

// Shortens items to an even share of the budget, then keeps them in rank order until the next would not fit.
function pack(
	items: Item[],
	view: (shown: Item[]) => unknown,
	chunkCopies = 1,
): Item[] {
	const count = items.reduce(
		(weight, item) => weight + ("chunk" in item ? chunkCopies : 1),
		0,
	)
	const share =
		Math.floor(MAX_STRUCTURED_BYTES / Math.max(count, 1)) - ITEM_OVERHEAD_BYTES
	const cap = (max: number) => Math.min(max, Math.max(MIN_ITEM_BYTES, share))
	const shown: Item[] = []
	for (const item of items) {
		shown.push(clip(item, cap))
		if (jsonByteLength(view(shown)) > MAX_STRUCTURED_BYTES) {
			shown.pop()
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

function resultLines(
	shown: Item[],
	matched: number,
	offset: number,
	found: number,
	searchMode: SearchMode,
): string[] {
	const lines = [
		...memoryLines("##", memoriesOf(shown)),
		...chunkLines("##", chunksOf(shown)),
	]
	if (lines.length > 0) {
		lines.push(
			`Showing ranks ${offset + 1}-${offset + shown.length} of ${matched} matches.`,
		)
		return lines
	}
	if (found > 0)
		return ["More results matched but did not fit in this response."]
	if (offset > 0) return ["No more matching results."]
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
			`More results remain. To see them, call search_memory again with the same query, searchMode, namespace and filter, plus cursor: "${nextCursor}". That runs the search again as another metered search, and the ranking can shift in between.`,
		)
	return lines
}
