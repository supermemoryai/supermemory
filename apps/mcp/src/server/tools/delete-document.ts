import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import { documentIdSchema } from "./add-memory"
import { DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS } from "./annotations"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import {
	type DeleteDocumentOutput,
	deleteDocumentOutputSchema,
} from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

const MAX_IDS = 100

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		documentIds: z
			.array(documentIdSchema)
			.min(1)
			.max(MAX_IDS)
			.describe(
				"IDs of the documents to delete: IDs add_memory returned, your own IDs passed to add_memory, or document IDs from list_documents or search_memory. Memory IDs are not document IDs.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"delete_document",
		{
			title: "Delete Document",
			description:
				"Permanently delete saved documents from one space, with their passages and the memories extracted from them. This cannot be undone, so confirm with the user first; use get_document to check a document when unsure. To remove one remembered fact but keep its source, use forget_memory instead. Pass namespace when the documents are not in the active space.",
			inputSchema,
			outputSchema: deleteDocumentOutputSchema,
			annotations: DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const result = await client.deleteDocuments([
					...new Set(args.documentIds),
				])
				const lines = [
					`Deleted ${result.count} document${result.count === 1 ? "" : "s"} from space ${result.namespace}.`,
					...result.errors.map((error) => `- ${error.id}: ${error.error}`),
				]
				const structuredContent: DeleteDocumentOutput = withLegacyNamespace({
					namespace: result.namespace,
					deleted: result.count,
					errors: result.errors,
				})
				return {
					content: [textContent(lines.join("\n"))],
					structuredContent,
					...(result.count === 0 && { isError: true }),
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
