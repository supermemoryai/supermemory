import { z } from "zod"
import { getMemoryText } from "../client"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { foldHistory } from "./fold-history"
import {
	searchMemoryOutputSchema,
	type SearchMemoryOutput,
} from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

const SEARCH_RESULT_LIMIT = 10

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		query: z
			.string()
			.max(1000, "Query exceeds maximum length")
			.describe("The search query to find relevant memories"),
		includeHistory: z
			.boolean()
			.optional()
			.default(false)
			.describe(
				"Include superseded versions and related memory chains (updates/extends/derives). Use when the user asks what changed, what was true earlier, or whether past decisions conflicted.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"search_memory",
		{
			title: "Search Memories",
			description:
				"Search memories in one space with a natural-language query. Returns matching memories only — not the space profile. Each result has a memory ID (for forget_memory) and, when it has one, the ID of its source document (for get_document). Pass includeHistory: true when asked what changed, what was true earlier, or whether past decisions conflicted to include superseded versions and related memory chains. If you need who-the-user-is, preferences, or recent context after searching, call get_profile. When the user names a space, resolve it with list_spaces and pass namespace; otherwise use the active space.",
			inputSchema,
			outputSchema: searchMemoryOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const includeHistory = Boolean(args.includeHistory)

				const searchResult = includeHistory
					? await client.search(args.query, SEARCH_RESULT_LIMIT, {
							includeHistory: true,
						})
					: await client.search(args.query)

				const results = searchResult.results.map((result) => ({
					id: result.id,
					text: getMemoryText(result),
					similarity: result.similarity,
					...(result.documentId && { documentId: result.documentId }),
					...(includeHistory &&
						result.documentTitle && { title: result.documentTitle }),
					...(includeHistory &&
						result.isLatest !== undefined && { isLatest: result.isLatest }),
					...(includeHistory &&
						result.eventDate && { eventDate: result.eventDate }),
					...(includeHistory &&
						result.createdAt && { createdAt: result.createdAt }),
					...(includeHistory &&
						result.updatedAt && { updatedAt: result.updatedAt }),
					...(includeHistory && result.related && { related: result.related }),
				}))

				const parts: string[] = []
				let historySummary:
					| { supersededCount: number; hitResultCap: boolean }
					| undefined

				if (includeHistory) {
					const folded = foldHistory(searchResult.results, {
						limit: SEARCH_RESULT_LIMIT,
					})
					historySummary = {
						supersededCount: folded.supersededCount,
						hitResultCap: folded.hitResultCap,
					}
					if (searchResult.results.length > 0) {
						parts.push("## Matching memories")
						if (folded.text) {
							parts.push(folded.text)
						}
					} else {
						parts.push("No matching memories found.")
					}
				} else if (searchResult.results.length > 0) {
					parts.push("## Matching memories")
					for (const result of searchResult.results) {
						const text = getMemoryText(result)
						const similarity = (result.similarity * 100).toFixed(0)
						const source = result.documentId
							? ` (document: ${result.documentId})`
							: ""
						parts.push(`- ${result.id} [${similarity}%] ${text}${source}`)
					}
				} else {
					parts.push("No matching memories found.")
				}

				const structuredContent: SearchMemoryOutput = withLegacyNamespace({
					query: args.query,
					namespace,
					results,
					total: searchResult.total,
					timing: searchResult.timing,
					...(historySummary && { historySummary }),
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
