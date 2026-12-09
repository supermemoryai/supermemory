import { z } from "zod"
import { formatDocument, getDocumentContent } from "../format"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import {
	getDocumentOutputSchema,
	type GetDocumentOutput,
} from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		documentId: z
			.string()
			.min(1, "Document ID is required")
			.max(255, "Document ID exceeds maximum length")
			.describe(
				"Document ID from list_documents, or the document ID shown on a search_memory or list_memories result. Memory IDs are not document IDs.",
			),
		offset: z
			.number()
			.int()
			.min(0)
			.optional()
			.default(0)
			.describe(
				"Character offset to start reading content from (default 0). Content comes back 100,000 characters at a time; pass nextOffset from the previous call to read the rest.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"get_document",
		{
			title: "Get Document",
			description:
				"Read one stored document by ID from one space, including its summary, available content, and memory extraction status (dreamingStatus) when available. Content comes back 100,000 characters at a time: when contentTruncated is true, call again with offset set to nextOffset. Get document IDs from list_documents or from the document shown on a search_memory result. When the document is in a named space, resolve it with list_spaces and pass namespace; otherwise use the active space.",
			inputSchema,
			outputSchema: getDocumentOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const document = await client.getDocument(args.documentId)
				const offset = args.offset ?? 0
				const { content, truncated, contentLength, nextOffset } =
					getDocumentContent(document, offset)
				const structuredContent: GetDocumentOutput = withLegacyNamespace({
					namespace,
					document: {
						id: document.id,
						title: document.title,
						type: document.type,
						status: document.system.status,
						dreamingStatus: document.system.dreamingStatus,
						createdAt: document.system.createdAt,
						updatedAt: document.system.updatedAt,
						summary: document.summary,
						content,
						contentTruncated: truncated,
						contentLength,
						nextOffset,
					},
				})

				return {
					content: [textContent(formatDocument(document, offset))],
					structuredContent,
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
