import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import {
	searchMemoryOutputSchema,
	type SearchMemoryOutput,
} from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

export function register(
	deps: Pick<
		ToolDeps,
		"server" | "resolveNamespace" | "getClient" | "errorResult"
	>,
) {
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
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"search_memory",
		{
			title: "Search Memories and Documents",
			description:
				"Search everything saved in one space: extracted memories and passages from uploaded documents, including SuperRAG sources. Use only memory IDs from results with forget_memory; use source document IDs with get_document. Call get_profile for the space profile. Resolve a named space with list_spaces and pass namespace; otherwise use the active space.",
			inputSchema,
			outputSchema: searchMemoryOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)

				const { results, passages, timing } = await client.search(args.query)

				const parts: string[] = []
				if (results.length > 0) {
					parts.push("## Matching memories")
					for (const result of results) {
						const similarity = (result.similarity * 100).toFixed(0)
						const source = result.documentId
							? ` (document: ${result.documentId})`
							: ""
						parts.push(
							`- ${result.id} [${similarity}%] ${result.text}${source}`,
						)
					}
				}
				if (passages === null) {
					if (!results.length) parts.push("No matching memories found.")
					parts.push("Document passages were unavailable for this search.")
				} else if (passages.length > 0) {
					parts.push("## Matching document passages")
					for (const passage of passages) {
						const source = [
							passage.title,
							passage.documentId && `document: ${passage.documentId}`,
						]
							.filter(Boolean)
							.join("; ")
						parts.push(
							`- [${(passage.similarity * 100).toFixed(0)}%] ${passage.text}${source ? ` (${source})` : ""}`,
						)
					}
				}
				if (parts.length === 0)
					parts.push("No matching memories or document passages found.")

				const structuredContent: SearchMemoryOutput = withLegacyNamespace({
					query: args.query,
					namespace,
					results,
					...(args.includeStructuredPassages &&
						passages !== null && { passages }),
					total: results.length,
					timing,
				})

				return {
					content: [textContent(parts.join("\n"))],
					structuredContent,
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
