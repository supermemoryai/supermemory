import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { ADDITIVE_MEMORY_TOOL_ANNOTATIONS } from "./annotations"
import { addMemoryOutputSchema, type AddMemoryOutput } from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

const GENERATED_ID = /^[1-9A-HJ-NP-Za-km-z]{22}$/
const PADDED_GENERATED_ID = /^[1-9A-HJ-NP-Za-km-z]{22} +$/

export const documentIdSchema = z
	.string()
	.min(1, "Document ID is required")
	.max(255, "Document ID must be 255 characters or less")
	.refine((id) => !id.includes("\0"), "Document ID must not contain NUL")
	.refine(
		(id) => !PADDED_GENERATED_ID.test(id),
		"Document ID must not be a Supermemory-generated ID followed by spaces",
	)

export const documentMetadataSchema = z
	.record(
		z
			.string()
			.min(1)
			.refine(
				(key) => !key.startsWith("sm_"),
				"Metadata keys starting with sm_ are reserved",
			),
		z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
	)
	.refine(
		(metadata) => Object.keys(metadata).length > 0,
		"Pass at least one metadata key",
	)
	.describe(
		"Document metadata, such as {title: 'Q3 plan', author: 'Jane Doe', tags: ['planning']}.",
	)

// Loose input so a pre-v5 action such as "forget" fails loudly instead of being stripped and saved.
export function register(deps: ToolDeps) {
	const inputSchema = z.looseObject({
		content: z
			.string()
			.max(200000, "Content exceeds maximum length")
			.describe(
				"The information to save, written as plain statements of fact about the user or their work",
			),
		id: documentIdSchema
			.optional()
			.describe(
				"Your own document ID, such as a file path or note key, never an ID Supermemory returned. Saving again with the same ID appends the new content to that document instead of creating a copy.",
			),
		metadata: documentMetadataSchema.optional(),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"add_memory",
		{
			title: "Save Memory",
			description:
				"Save information the user has shared (facts, preferences, decisions, project details) to their Supermemory so it can be recalled in later conversations. Each call adds a new document to the user's ACTIVE space, unless id names a document already saved there: then the new content is appended to that document, keeping its history, and the metadata keys passed replace those keys. To change a document by an ID Supermemory returned, or to replace its content, use update_document. Pass metadata such as title or author to describe the document. Memories are extracted in the background, so they may take a moment to show up in search. Pass namespace only to override the active space. To remove an outdated fact, use forget_memory; to change or remove a whole document, use update_document or delete_document.",
			inputSchema,
			outputSchema: addMemoryOutputSchema,
			annotations: ADDITIVE_MEMORY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			if (args.action !== undefined && args.action !== "save") {
				return deps.errorResult(
					new Error(
						"add_memory only saves, so nothing was forgotten. To forget, find the memory IDs with search_memory and pass them to forget_memory.",
					),
				)
			}
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)

				const { id, metadata } = args
				if (
					id !== undefined &&
					(args.namespaces !== undefined ||
						(args.namespace !== undefined &&
							args.containerTag !== undefined &&
							args.namespace !== args.containerTag))
				) {
					throw new Error(
						"Saving with id needs one space: pass namespace only, or nothing for the active space.",
					)
				}
				if (id !== undefined && GENERATED_ID.test(id)) {
					throw new Error(
						"This looks like a document ID Supermemory generated, and saving with it would create a second document instead of changing that one. To change that document, use update_document. To save under your own ID, choose one such as a file path or note key.",
					)
				}
				const result =
					id === undefined && metadata === undefined
						? await client.createMemory(args.content)
						: await client.createMemory(args.content, { id, metadata })
				const message = `Document accepted (ID: ${result.id}, space: ${result.namespace}). Memories are extracted in the background and can take a moment to show up in search.`
				const structuredContent: AddMemoryOutput = withLegacyNamespace({
					action: "save",
					success: true,
					namespace: result.namespace,
					message,
					id: result.id,
					status: result.status,
				})
				return {
					content: [textContent(message)],
					structuredContent,
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
