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

const relatedMemoryItemSchema = z.object({
	id: z.string(),
	relation: z.enum(["updates", "extends", "derives"]),
	version: z.number().nullable().optional(),
	memory: z.string(),
	eventDate: z.string().optional(),
	updatedAt: z.string(),
})

export const searchMemoryOutputSchema = z.object({
	query: z.string(),
	namespace: z.string(),
	...legacyNamespaceOutput,
	profile: z
		.object({
			static: z.array(z.string()),
			dynamic: z.array(z.string()),
		})
		.optional(),
	results: z.array(
		z.object({
			id: z.string(),
			text: z.string(),
			similarity: z.number(),
			documentId: z.string().optional(),
			title: z.string().optional(),
			isLatest: z.boolean().optional(),
			eventDate: z.string().optional(),
			createdAt: z.string().optional(),
			updatedAt: z.string().optional(),
			related: z
				.object({
					parents: z.array(relatedMemoryItemSchema),
					children: z.array(relatedMemoryItemSchema),
					siblings: z.array(relatedMemoryItemSchema),
				})
				.optional(),
		}),
	),
	total: z.number(),
	timing: z.number(),
	historySummary: z
		.object({
			supersededCount: z.number(),
			hitResultCap: z.boolean(),
		})
		.optional(),
})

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
