import { z } from "zod"
import { legacyNamespaceOutput } from "./compat"
import {
	namespaceAccessSchema,
	memoriesListSchema,
	paginationSchema,
	sessionScopeSchema,
} from "../../shared/types"

const documentStatusSchema = z
	.string()
	.describe(
		"Document processing state. done means the content is processed; memories may still be pending, see dreamingStatus.",
	)

const dreamingStatusSchema = z
	.enum(["dreaming", "done"])
	.optional()
	.describe(
		"Memory extraction status, present when the API returns it. dreaming: pending, running, or retrying after a failure. done: settled, possibly with no memories. Neither done means memories are searchable yet.",
	)

const documentSummarySchema = z.object({
	id: z.string(),
	title: z.string().nullable(),
	type: z.string(),
	status: documentStatusSchema,
	dreamingStatus: dreamingStatusSchema,
	createdAt: z.string(),
	updatedAt: z.string(),
	summary: z.string().nullable(),
})

export const addMemoryOutputSchema = z.object({
	action: z.enum(["save", "forget"]),
	success: z.boolean(),
	namespace: z.string(),
	...legacyNamespaceOutput,
	message: z.string(),
	id: z.string().optional().describe("Accepted document ID, not a memory ID"),
	status: documentStatusSchema.optional(),
	forgotten: z
		.array(z.object({ id: z.string(), memory: z.string() }))
		.optional(),
	errors: z.array(z.object({ id: z.string(), error: z.string() })).optional(),
	candidates: z
		.array(
			z.object({ id: z.string(), text: z.string(), similarity: z.number() }),
		)
		.optional(),
})

export type AddMemoryOutput = z.infer<typeof addMemoryOutputSchema>

export const forgetMemoryOutputSchema = addMemoryOutputSchema.extend({
	action: z.literal("forget"),
})

export const deleteDocumentOutputSchema = z.object({
	namespace: z.string(),
	deleted: z.number().describe("Number of documents deleted"),
	errors: z
		.array(z.object({ id: z.string(), error: z.string() }))
		.describe("Documents that were not deleted, and why"),
})

export type DeleteDocumentOutput = z.infer<typeof deleteDocumentOutputSchema>

export const getDocumentOutputSchema = z.object({
	namespace: z.string(),
	...legacyNamespaceOutput,
	document: z.object({
		id: z.string(),
		title: z.string().nullable(),
		type: z.string(),
		status: documentStatusSchema,
		dreamingStatus: dreamingStatusSchema,
		createdAt: z.string(),
		updatedAt: z.string(),
		summary: z.string().nullable(),
		content: z.string().nullable(),
		contentTruncated: z.boolean(),
		contentLength: z.number().int().nonnegative().optional(),
		nextOffset: z.number().int().nonnegative().nullable().optional(),
	}),
})

export type GetDocumentOutput = z.infer<typeof getDocumentOutputSchema>

export const listDocumentsOutputSchema = z.object({
	documents: z.array(documentSummarySchema),
	pagination: paginationSchema,
})

export type ListDocumentsOutput = z.infer<typeof listDocumentsOutputSchema>

export const listMemoriesOutputSchema = memoriesListSchema

export type ListMemoriesOutput = z.infer<typeof listMemoriesOutputSchema>

const rankSchema = z
	.number()
	.int()
	.positive()
	.optional()
	.describe("Position of this result among all matches, starting at 1")

const searchMemoryResultSchema = z.object({
	id: z.string(),
	text: z.string(),
	similarity: z.number(),
	documentId: z.string().optional(),
	title: z.string().optional(),
	rank: rankSchema,
})

const searchChunkSchema = z.object({
	text: z.string(),
	similarity: z.number(),
	documentId: z.string().nullable(),
	title: z.string().nullable(),
	rank: rankSchema,
})

const matchedSchema = z
	.number()
	.int()
	.nonnegative()
	.optional()
	.describe("Results that matched, counted within the top 100")

export const searchMemoryOutputSchema = z.object({
	query: z.string(),
	namespace: z.string().optional(),
	...legacyNamespaceOutput,
	profile: z
		.object({
			static: z.array(z.string()),
			dynamic: z.array(z.string()),
		})
		.optional(),
	results: z.array(searchMemoryResultSchema).optional(),
	chunks: z
		.array(searchChunkSchema)
		.optional()
		.describe(
			"Matching document passages; returned whenever searchMode, limit, cursor, filter or namespaces is passed",
		),
	passages: z
		.array(searchChunkSchema)
		.optional()
		.describe(
			"Deprecated: chunks for callers that pass includeStructuredPassages",
		),
	total: z
		.number()
		.optional()
		.describe(
			"Number of matching memories in results; excludes document passages.",
		),
	matched: matchedSchema,
	groups: z
		.array(
			z.object({
				namespace: z.string(),
				results: z.array(searchMemoryResultSchema),
				chunks: z.array(searchChunkSchema),
				total: z.number(),
				matched: matchedSchema,
				exhausted: z
					.boolean()
					.optional()
					.describe("No results were left here, so it was not searched again"),
				error: z
					.string()
					.optional()
					.describe("Why searching this space failed"),
			}),
		)
		.optional()
		.describe("One entry per space when namespaces is passed"),
	nextCursor: z
		.string()
		.nullable()
		.optional()
		.describe(
			"Pass as cursor with the same arguments for the next results; null when none remain",
		),
	rankingChanged: z
		.boolean()
		.optional()
		.describe(
			"Results shown before have moved in the ranking since the previous call, so results may repeat or be skipped",
		),
	timing: z.number(),
})

export type SearchMemoryResult = z.infer<typeof searchMemoryResultSchema>
export type SearchChunk = z.infer<typeof searchChunkSchema>
export type SearchMemoryOutput = z.infer<typeof searchMemoryOutputSchema>

export const getProfileOutputSchema = z.object({
	namespace: z.string(),
	...legacyNamespaceOutput,
	profile: z.object({
		static: z.array(z.string()),
		dynamic: z.array(z.string()),
	}),
})

export type GetProfileOutput = z.infer<typeof getProfileOutputSchema>

export const whoAmIOutputSchema = z.object({
	userId: z.string(),
	email: z.string().optional(),
	name: z.string().optional(),
	role: z.string(),
	accessType: z.enum(["full", "restricted"]),
	activeSpace: z.string().nullable(),
	assignedSpaces: z.array(namespaceAccessSchema).nullable(),
	scope: sessionScopeSchema.optional(),
	client: z
		.object({
			name: z.string(),
			version: z.string().optional(),
		})
		.optional(),
})

export type WhoAmIOutput = z.infer<typeof whoAmIOutputSchema>
