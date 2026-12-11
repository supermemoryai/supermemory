import { z } from "zod"
import { listSpacesOutputSchema } from "../../shared/types"
import { compactText } from "../format"
import { emptySpacesMessage } from "../space"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { withLegacyNamespaces } from "./compat"
import { capResult, textContent, type ToolDeps } from "./types"

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		page: z
			.number()
			.int()
			.min(1)
			.optional()
			.describe(
				"Page number (1-based, default 1). Pass 1 on the first call to also get pagination, then follow it to the last page.",
			),
		limit: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe("Spaces per page (default 100, max 100)"),
	})

	deps.server.registerTool(
		"list_spaces",
		{
			title: "List Spaces",
			description:
				"List the spaces available to the user. Returns each space's key, description, document/memory counts, and last update. Use this first to resolve a named space before calling a space-aware tool, or when the user asks which space may contain something. The list is auto-filtered to spaces the user can access. Up to 100 spaces come back per page: pass page (1 on the first call) and, while pagination.currentPage is below pagination.totalPages, call again with the next page.",
			inputSchema,
			outputSchema: listSpacesOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const paged = args.page !== undefined || args.limit !== undefined
				const { namespaces, pagination: page } = await deps
					.getClient()
					.listNamespacePage(args.page ?? 1, args.limit ?? 100)
				const pagination = {
					currentPage: page.currentPage,
					limit: page.limit ?? args.limit ?? 100,
					totalItems: page.totalItems,
					totalPages: page.totalPages,
				}
				const pageFields = paged ? { pagination } : {}

				if (namespaces.length === 0) {
					const text =
						pagination.currentPage > 1
							? `No spaces on page ${pagination.currentPage} (${pagination.totalPages} page${pagination.totalPages === 1 ? "" : "s"} total).`
							: await deps
									.getSession()
									.then(emptySpacesMessage, () => "No spaces found.")
					return {
						content: [textContent(text)],
						structuredContent: { spaces: [], count: 0, ...pageFields },
					}
				}

				const lines = namespaces.map(
					(space) =>
						`- ${space.namespace} (${space.documentCount} docs, ${space.memoryCount} memories)`,
				)
				const parts = [
					`Available spaces (page ${pagination.currentPage} of ${pagination.totalPages}, ${pagination.totalItems} total):`,
					...lines,
				]
				if (pagination.currentPage < pagination.totalPages) {
					parts.push(
						"",
						`More available - call list_spaces with page: ${pagination.currentPage + 1}, limit: ${pagination.limit}.`,
					)
				}

				const spaces = withLegacyNamespaces(
					namespaces.map((entry) => ({
						namespace: entry.namespace,
						description:
							entry.description && entry.description.length > 200
								? compactText(entry.description, 200)
								: entry.description,
						documentCount: entry.documentCount,
						memoryCount: entry.memoryCount,
						updatedAt: entry.updatedAt,
					})),
				)
				return capResult(
					{
						content: [textContent(parts.join("\n"))],
						structuredContent: { spaces, count: spaces.length, ...pageFields },
					},
					"This page of spaces is too large to return. Call list_spaces with a smaller limit, such as limit: 10.",
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
