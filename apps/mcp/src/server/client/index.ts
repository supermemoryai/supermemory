import Supermemory from "supermemory"
import type {
	FilterExpression,
	GetDocumentsResponse,
	ListResponseDocumentsItem,
	ListResponseMemoriesItem,
	ListResponsePagination,
} from "supermemory"
import {
	type DocumentMemoryEntry,
	type DocumentWithMemories,
	type GraphApiPage,
	type GraphDocumentsPage,
	graphApiPageSchema,
	type MemoriesList,
	type MemoryEntry,
	type MemoryEntryHistory,
	type NamespaceInfo,
} from "../../shared/types"

const MAX_CHARS = 200000
export const DEFAULT_NAMESPACE = "sm_project_default"
const FETCH_TIMEOUT_MS = 30_000
const MCP_SOURCE = "supermemory-mcp"
const NAMESPACE_PAGE_LIMIT = 100
export const GRAPH_PAGE_LIMIT = 100
// v4 defaults; v5 lowered the threshold to 0.3.
const SEARCH_THRESHOLD = 0.6
const MEMORY_LIMIT = 10
const PASSAGE_LIMIT = 5
const PASSAGE_CHARS = 2000
export const RANKED_TOP_K = 100
const HYBRID_MIN_TYPE_SHARE = 0.3
// Analytics matches on this text to tag quota errors, keep them in sync.
export const OUT_OF_CREDITS_MESSAGE =
	"Out of credits. This Supermemory account has no credits left, so calls like this one are refused until someone tops up or upgrades at https://console.supermemory.ai/billing. Retrying will not help: stop and tell the user. Calls work again within a minute of a top-up."
const CREDIT_REFUSAL_TTL_MS = 60_000
const CREDIT_REFUSAL_MAX_ENTRIES = 1000
const creditRefusals = new Map<string, number>()

export type {
	DocumentMemoryEntry,
	DocumentWithMemories,
	GraphDocumentsPage,
	NamespaceInfo,
}

type DreamingStatus = "dreaming" | "done"

export type DocumentMetadata = Record<
	string,
	string | number | boolean | string[]
>

export interface DocumentSummary {
	id: string
	title: string | null
	type: string
	status: string
	dreamingStatus?: DreamingStatus
	createdAt: string
	updatedAt: string
	summary: string | null
	url: string | null
}

export type DocumentDetails = GetDocumentsResponse & {
	system: { dreamingStatus?: DreamingStatus }
}

export interface DocumentsListResponse {
	documents: DocumentSummary[]
	pagination: ListResponsePagination
}

export interface NamespacesListResponse {
	namespaces: NamespaceInfo[]
	pagination: ListResponsePagination
}

export type { MemoryEntry, MemoryEntryHistory }
export type MemoryEntriesResponse = MemoriesList

interface SearchResult {
	results: {
		id: string
		text: string
		similarity: number
		documentId?: string
	}[]
	passages: {
		text: string
		similarity: number
		documentId: string | null
		title: string | null
	}[]
	timing: number
}

export type SearchMode = "hybrid" | "memories" | "chunks"

export interface RankedHit {
	id: string
	kind: "memory" | "chunk"
	text: string
	similarity: number
	documentId: string | null
	title: string | null
}

export interface MetadataEquality {
	field: string
	value: string | number | boolean
}

export interface Profile {
	static: string[]
	dynamic: string[]
}

export interface ProfileResponse {
	profile: Profile
}

function limitByChars(text: string, maxChars = MAX_CHARS): string {
	return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text
}

function toFilterExpression({
	field,
	value,
}: MetadataEquality): FilterExpression {
	return typeof value === "string"
		? { field, operator: "eq", value }
		: { field, operator: "eq", value }
}

function mapDocumentSummary(
	document: ListResponseDocumentsItem & {
		system: { dreamingStatus?: DreamingStatus }
	},
): DocumentSummary {
	return {
		id: document.id,
		title: document.title,
		type: document.type,
		status: document.system.status,
		dreamingStatus: document.system.dreamingStatus,
		createdAt: document.system.createdAt,
		updatedAt: document.system.updatedAt,
		summary: document.summary,
		url: document.url,
	}
}

function mapMemoryEntry(memory: ListResponseMemoriesItem): MemoryEntry {
	return {
		id: memory.id,
		memory: memory.memory,
		version: memory.version,
		isLatest: memory.isLatest,
		isForgotten: memory.isForgotten,
		isStatic: memory.isStatic,
		isInference: memory.isInference,
		createdAt: memory.system.createdAt,
		updatedAt: memory.system.updatedAt,
	}
}

function objectProperty(value: unknown, key: string): unknown {
	return value && typeof value === "object"
		? Reflect.get(value, key)
		: undefined
}

function retryAfterSeconds(error: unknown): number | undefined {
	const headers = objectProperty(
		objectProperty(error, "rawResponse"),
		"headers",
	)
	if (!(headers instanceof Headers)) return undefined
	const seconds = Number(headers.get("Retry-After"))
	return Number.isInteger(seconds) && seconds > 0 ? seconds : undefined
}

function apiErrorText(
	status: number,
	message: string | undefined,
	retryAfter?: number,
): string | undefined {
	switch (status) {
		case 400:
		case 422:
			return message || "Invalid request. Check your input."
		case 401:
			return "Authentication failed. Please re-authenticate."
		case 402:
			return OUT_OF_CREDITS_MESSAGE
		case 403:
			return (
				message ||
				"Access forbidden. This connection may be read-only or scoped to specific spaces — reconnect with broader access, or check your account status."
			)
		case 404:
			return "Not found."
		case 429:
			return retryAfter
				? `Rate limit exceeded. Wait ${retryAfter} seconds before trying again.`
				: "Rate limit exceeded. Please wait and try again."
		default:
			return status >= 500 ? "Server error. Please try again later." : undefined
	}
}

// Unwrap {"error": "..."} bodies so users see the real reason, not raw JSON.
function extractApiErrorMessage(raw: unknown): string | undefined {
	if (!raw) return undefined
	if (typeof raw === "object") {
		const error = objectProperty(raw, "error")
		if (typeof error === "string" && error) return error
		const message = objectProperty(raw, "message")
		if (typeof message === "string" && message) return message
		return undefined
	}
	if (typeof raw !== "string") return undefined
	try {
		return extractApiErrorMessage(JSON.parse(raw)) ?? raw
	} catch {
		return raw
	}
}

export interface NamespaceSettings {
	namespace: string
	supportingContext: string | null
	createdAt: string
	updatedAt: string
}

// Folds the v5 node/edge graph back into documents with nested memories, mirroring console-v2's use-graph-api.
function toGraphDocuments(page: GraphApiPage): DocumentWithMemories[] {
	const memories = new Map<
		string,
		Extract<GraphApiPage["nodes"][number], { kind: "memory" }>
	>()
	for (const node of page.nodes) {
		if (node.kind === "memory") memories.set(node.id, node)
	}
	const sources = new Map<string, string[]>()
	const relations = new Map<
		string,
		NonNullable<DocumentMemoryEntry["memoryRelations"]>
	>()
	for (const edge of page.edges) {
		if (edge.type === "source") {
			sources.set(edge.source, [
				...(sources.get(edge.source) ?? []),
				edge.target,
			])
			continue
		}
		relations.set(edge.target, {
			...relations.get(edge.target),
			[edge.source]: edge.type,
		})
	}
	return page.nodes.flatMap((node) => {
		if (node.kind !== "document") return []
		return {
			id: node.id,
			title: node.title,
			summary: node.summary,
			type: node.type,
			createdAt: node.createdAt,
			updatedAt: node.updatedAt,
			memoryEntries: (sources.get(node.id) ?? []).flatMap((memoryId) => {
				const mem = memories.get(memoryId)
				if (!mem) return []
				return {
					id: mem.id,
					memory: mem.memory,
					spaceId: "",
					isStatic: mem.isStatic,
					isLatest: mem.isLatest,
					isForgotten: mem.isForgotten,
					forgetAfter: mem.forgetAfter,
					forgetReason: mem.forgetReason,
					version: mem.version,
					parentMemoryId: mem.parentMemoryId,
					rootMemoryId: mem.rootMemoryId,
					memoryRelations: relations.get(mem.id) ?? {},
					createdAt: mem.createdAt,
					updatedAt: mem.updatedAt,
				}
			}),
		}
	})
}

const isNotFound = (error: unknown): boolean => {
	const e = error as { statusCode?: number; status?: number }
	return e?.statusCode === 404 || e?.status === 404
}

export class SupermemoryClient {
	private client: Supermemory
	private namespace: string
	private hasExplicitNamespace: boolean
	private bearerToken: string
	private apiUrl: string

	constructor(
		bearerToken: string,
		namespace?: string,
		apiUrl = "https://api.supermemory.ai",
	) {
		this.bearerToken = bearerToken
		this.apiUrl = apiUrl
		this.client = new Supermemory({
			apiKey: bearerToken,
			baseUrl: apiUrl,
			timeoutInSeconds: FETCH_TIMEOUT_MS / 1000,
			headers: { "x-sm-source": MCP_SOURCE },
		})
		this.hasExplicitNamespace = Boolean(namespace)
		this.namespace = namespace || DEFAULT_NAMESPACE
	}

	async createMemory(
		content: string,
		document: { id?: string; metadata?: DocumentMetadata } = {},
	): Promise<{ id: string; status: string; namespace: string }> {
		this.refuseWhileOutOfCredits("Create memory request")
		try {
			const result = await this.client.add(
				this.namespace,
				{
					content,
					...(document.id && { id: document.id }),
					metadata: { ...document.metadata, sm_source: MCP_SOURCE },
				},
				document.id ? { maxRetries: 0 } : undefined,
			)
			return {
				id: result.id,
				status: result.status,
				namespace: this.namespace,
			}
		} catch (error) {
			this.handleOperationError("Create memory request", error)
		}
	}

	// Retrying an append or a replacement whose response was lost would apply it twice.
	async updateDocument(
		id: string,
		changes: { content?: string; metadata?: DocumentMetadata },
	): Promise<{ id: string; status: string; namespace: string }> {
		this.refuseWhileOutOfCredits("Update document request")
		try {
			const result = await this.client.documents.update(
				this.namespace,
				id,
				changes,
				{ maxRetries: 0 },
			)
			return {
				id: result.id,
				status: result.status,
				namespace: this.namespace,
			}
		} catch (error) {
			this.handleOperationError("Update document request", error)
		}
	}

	// Retrying a committed delete would report the deleted documents as not found.
	async deleteDocuments(ids: string[]): Promise<{
		count: number
		errors: { id: string; error: string }[]
		namespace: string
	}> {
		try {
			const result = await this.client.documents.delete(
				this.namespace,
				{ ids },
				{ maxRetries: 0 },
			)
			return {
				count: result.count,
				errors: result.errors,
				namespace: this.namespace,
			}
		} catch (error) {
			this.handleOperationError("Delete document request", error)
		}
	}

	// Retrying a committed mutation can turn its success into a misleading not-found result.
	async forgetByIds(ids: string[]): Promise<{
		forgotten: { id: string; memory: string }[]
		errors: { id: string; error: string }[]
		namespace: string
	}> {
		this.refuseWhileOutOfCredits("Forget memory request")
		try {
			const result = await this.client.memories.forget(
				this.namespace,
				{ ids },
				{ maxRetries: 0 },
			)
			return {
				forgotten: result.matches.map((m) => ({
					id: m.id,
					memory: limitByChars(m.memory, 200),
				})),
				errors: result.errors,
				namespace: this.namespace,
			}
		} catch (error) {
			this.handleOperationError("Forget memory request", error)
		}
	}

	async search(
		query: string,
		searchMode: "hybrid" | "memories" = "hybrid",
		limit = Math.ceil(MEMORY_LIMIT / HYBRID_MIN_TYPE_SHARE),
	): Promise<SearchResult> {
		this.refuseWhileOutOfCredits("Search request")
		try {
			const result = await this.client.search(
				this.namespace,
				{
					query,
					limit,
					searchMode,
					threshold: SEARCH_THRESHOLD,
					include: { documents: true },
				},
				searchMode === "hybrid" ? { maxRetries: 0 } : undefined,
			)
			const results: SearchResult["results"] = []
			const passages: SearchResult["passages"] = []
			for (const hit of result.results) {
				const document = hit.included?.document
				if (hit.memory) {
					if (results.length >= MEMORY_LIMIT) continue
					results.push({
						id: hit.id,
						text: limitByChars(hit.memory),
						similarity: hit.similarity,
						...(document?.id && { documentId: document.id }),
					})
				} else if (hit.chunk && passages.length < PASSAGE_LIMIT) {
					passages.push({
						text: limitByChars(hit.chunk, PASSAGE_CHARS),
						similarity: hit.similarity,
						documentId: document?.id ?? null,
						title: document?.title ? limitByChars(document.title, 200) : null,
					})
				}
			}
			return { results, passages, timing: result.searchTime }
		} catch (error) {
			this.handleOperationError("Search request", error)
		}
	}

	// Always asks for the same top-K so a continuation re-ranks the same window.
	async searchRanked(
		query: string,
		searchMode: SearchMode,
		filter?: MetadataEquality,
	): Promise<{ hits: RankedHit[]; timing: number }> {
		this.refuseWhileOutOfCredits("Search request")
		try {
			const result = await this.client.search(
				this.namespace,
				{
					query,
					limit: RANKED_TOP_K,
					searchMode,
					threshold: SEARCH_THRESHOLD,
					include: { documents: true },
					...(filter && { filter: toFilterExpression(filter) }),
				},
				{ maxRetries: 0 },
			)
			const hits = result.results.flatMap((hit): RankedHit[] => {
				const text = hit.memory ?? hit.chunk
				if (!text) return []
				const document = hit.included?.document
				return [
					{
						id: hit.id,
						kind: hit.memory ? "memory" : "chunk",
						text,
						similarity: hit.similarity,
						documentId: document?.id ?? null,
						title: document?.title ? limitByChars(document.title, 200) : null,
					},
				]
			})
			return { hits, timing: result.searchTime }
		} catch (error) {
			this.handleOperationError("Search request", error)
		}
	}

	async getProfile(): Promise<ProfileResponse> {
		if (!this.hasExplicitNamespace) {
			return { profile: { static: [], dynamic: [] } }
		}

		this.refuseWhileOutOfCredits("Profile request")
		try {
			const result = await this.client.profile(this.namespace)
			return {
				profile: {
					static: result.profile.static.map((fact) => fact.memory),
					dynamic: result.profile.dynamic.map((fact) => fact.memory),
				},
			}
		} catch (error) {
			this.handleOperationError("Profile request", error)
		}
	}

	// v5 get returns settings only (no counts); null means missing or no access
	async getNamespace(namespace: string): Promise<NamespaceSettings | null> {
		try {
			const entry = await this.client.namespaces.get(namespace)
			return {
				namespace: entry.namespace,
				supportingContext: entry.supportingContext,
				createdAt: entry.system.createdAt,
				updatedAt: entry.system.updatedAt,
			}
		} catch (error) {
			if (isNotFound(error)) return null
			this.handleError(error)
		}
	}

	// One page is enough for pickers; single-namespace reads use getNamespace
	async listNamespaces(): Promise<NamespaceInfo[]> {
		const { namespaces } = await this.listNamespacePage()
		return namespaces
	}

	async listNamespacePage(
		page = 1,
		limit = NAMESPACE_PAGE_LIMIT,
	): Promise<NamespacesListResponse> {
		try {
			const result = await this.client.namespaces.list({ page, limit })
			return {
				namespaces: result.namespaces.map((entry) => ({
					id: entry.id,
					namespace: entry.namespace,
					description: entry.description,
					documentCount: entry.documentCount,
					memoryCount: entry.memoryCount,
					createdAt: entry.system.createdAt,
					updatedAt: entry.system.updatedAt,
				})),
				pagination: result.pagination,
			}
		} catch (error) {
			this.handleError(error)
		}
	}

	// The namespace graph feed is a hidden v5 route, so it isn't in the SDK.
	async getGraphDocuments(
		cursor?: string,
		limit = GRAPH_PAGE_LIMIT,
		options?: { signal?: AbortSignal },
	): Promise<GraphDocumentsPage> {
		try {
			const signal = options?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS)
			const url = new URL(
				`${this.apiUrl}/ns/${encodeURIComponent(this.namespace)}/graph`,
			)
			url.searchParams.set("limit", String(limit))
			if (cursor) url.searchParams.set("cursor", cursor)
			const response = await fetch(url, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${this.bearerToken}`,
					"Content-Type": "application/json",
					"x-sm-source": MCP_SOURCE,
				},
				body: "{}",
				signal,
			})
			if (!response.ok) {
				const message = extractApiErrorMessage(await response.text())
				throw Object.assign(new Error(message ?? ""), {
					status: response.status,
				})
			}
			const page = graphApiPageSchema.parse(await response.json())
			return { documents: toGraphDocuments(page), nextCursor: page.nextCursor }
		} catch (error) {
			this.handleError(error)
		}
	}

	async listDocuments(page = 1, limit = 50): Promise<DocumentsListResponse> {
		try {
			const result = await this.client.list(this.namespace, "documents", {
				page,
				limit,
				sort: "createdAt",
				order: "desc",
			})
			return {
				documents: result.documents.map(mapDocumentSummary),
				pagination: result.pagination,
			}
		} catch (error) {
			this.handleError(error)
		}
	}

	// Older search results handed out memory IDs as document IDs, so resolve those to their source document.
	async getDocument(id: string): Promise<DocumentDetails> {
		try {
			return await this.client.documents.get(this.namespace, id)
		} catch (error) {
			if (objectProperty(error, "statusCode") !== 404) this.handleError(error)
		}

		const documentId = await this.client.memories
			.get(this.namespace, id, { include: "documents" })
			.then((memory) => memory.included?.document?.id)
			.catch(() => undefined)
		if (!documentId) {
			throw new Error(
				`No document with ID "${id}" in space "${this.namespace}". Use a document ID from list_documents, or the document ID shown on a search_memory or list_memories result.`,
			)
		}
		try {
			return await this.client.documents.get(this.namespace, documentId)
		} catch (error) {
			this.handleError(error)
		}
	}

	async listMemoryEntries(
		page = 1,
		limit = 50,
	): Promise<MemoryEntriesResponse> {
		try {
			const result = await this.client.list(this.namespace, "memories", {
				page,
				limit,
				sort: "createdAt",
				order: "desc",
			})
			return {
				memoryEntries: result.memories.map(mapMemoryEntry),
				pagination: {
					currentPage: result.pagination.currentPage,
					limit: result.pagination.limit ?? limit,
					totalItems: result.pagination.totalItems,
					totalPages: result.pagination.totalPages,
				},
			}
		} catch (error) {
			this.handleError(error)
		}
	}

	private handleError(error: unknown): never {
		if (
			error instanceof Error &&
			(error.name === "AbortError" ||
				error.name === "TimeoutError" ||
				error.name === "SupermemoryTimeoutError")
		) {
			throw new Error("Request to Supermemory API timed out")
		}

		if (error instanceof TypeError) {
			if (
				error.message.includes("fetch") ||
				error.message.includes("network")
			) {
				throw new Error("Network error. Please check your connection.")
			}
		}

		// SDK errors carry statusCode and body; raw fetch errors carry status and message.
		const statusCode = objectProperty(error, "statusCode")
		const status =
			typeof statusCode === "number"
				? statusCode
				: objectProperty(error, "status")
		if (typeof status === "number") {
			const message =
				typeof statusCode === "number"
					? extractApiErrorMessage(objectProperty(error, "body"))
					: extractApiErrorMessage(objectProperty(error, "message"))
			const text = apiErrorText(status, message, retryAfterSeconds(error))
			if (text) throw Object.assign(new Error(text), { status })
		}

		if (error instanceof Error) throw error
		throw new Error(`Unexpected error: ${String(error)}`)
	}

	// A caller that ignores the refusal keeps calling, so repeats within a minute are answered here instead of by the API.
	private refuseWhileOutOfCredits(operation: string): void {
		const key = `${this.bearerToken}:${operation}`
		const expiresAt = creditRefusals.get(key)
		if (expiresAt === undefined) return
		if (expiresAt <= Date.now()) {
			creditRefusals.delete(key)
			return
		}
		throw Object.assign(
			new Error(`${operation} failed: ${OUT_OF_CREDITS_MESSAGE}`),
			{ status: 402 },
		)
	}

	private handleOperationError(operation: string, error: unknown): never {
		try {
			this.handleError(error)
		} catch (handledError) {
			const message =
				handledError instanceof Error
					? handledError.message
					: String(handledError)
			const status = objectProperty(handledError, "status")
			if (status === 402) {
				if (creditRefusals.size >= CREDIT_REFUSAL_MAX_ENTRIES) {
					creditRefusals.clear()
				}
				creditRefusals.set(
					`${this.bearerToken}:${operation}`,
					Date.now() + CREDIT_REFUSAL_TTL_MS,
				)
			}
			throw Object.assign(new Error(`${operation} failed: ${message}`), {
				status,
			})
		}
	}
}
