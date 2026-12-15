import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import { documentIdSchema, documentMetadataSchema } from "./add-memory"
import { DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS } from "./annotations"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import {
	type DocumentChangeOutput,
	documentChangeOutputSchema,
} from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		documentId: documentIdSchema.describe(
			"ID of the document to change: the ID add_memory returned, your own ID passed to add_memory, or a document ID from list_documents or search_memory. Memory IDs are not document IDs.",
		),
		content: z
			.string()
			.min(1)
			.max(200000, "Content exceeds maximum length")
			.optional()
			.describe(
				"New full content. Replaces the old content, and memories are extracted again.",
			),
		metadata: documentMetadataSchema
			.optional()
			.describe(
				"Metadata keys to set. Listed keys are replaced; other keys are kept.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"update_document",
		{
			title: "Update Document",
			description:
				"Change one saved document in a space: replace its content, set metadata keys, or both. New content replaces the old text and memories are extracted from it again in the background. To change a single remembered fact, use forget_memory and add_memory instead. Pass namespace when the document is not in the active space.",
			inputSchema,
			outputSchema: documentChangeOutputSchema,
			annotations: DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				if (args.content === undefined && args.metadata === undefined) {
					throw new Error("Pass content, metadata, or both to change.")
				}
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const result = await client.updateDocument(args.documentId, {
					content: args.content,
					metadata: args.metadata,
				})
				const message = `Document updated (ID: ${result.id}, space: ${result.namespace}).${args.content === undefined ? "" : " Memories are extracted again in the background and can take a moment to show up in search."}`
				const structuredContent: DocumentChangeOutput = withLegacyNamespace({
					namespace: result.namespace,
					message,
					id: result.id,
					status: result.status,
				})
				return { content: [textContent(message)], structuredContent }
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
