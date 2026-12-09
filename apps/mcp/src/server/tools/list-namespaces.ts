import { z } from "zod"
import { listSpacesOutputSchema } from "../../shared/types"
import { emptySpacesMessage } from "../space"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { withLegacyNamespaces } from "./compat"
import { textContent, type ToolDeps } from "./types"

export function register(deps: ToolDeps) {
	deps.server.registerTool(
		"list_spaces",
		{
			title: "List Spaces",
			description:
				"List the spaces available to the user. Returns each space's key, description, document/memory counts, and last update. Use this first to resolve a named space before calling a space-aware tool, or when the user asks which space may contain something. The list is auto-filtered to spaces the user can access.",
			inputSchema: z.object({
				page: z
					.number()
					.int()
					.min(1)
					.optional()
					.default(1)
					.describe("Page number (1-based)"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.default(100)
					.describe("Spaces per page (default 100, max 100)"),
			}),
			outputSchema: listSpacesOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const { namespaces, pagination: page } = await deps
					.getClient()
					.listNamespacePage(args.page ?? 1, args.limit ?? 100)
				const pagination = {
					currentPage: page.currentPage,
					limit: page.limit ?? args.limit ?? 100,
					totalItems: page.totalItems,
					totalPages: page.totalPages,
				}
				const spaces = withLegacyNamespaces(
					namespaces.map((entry) => ({
						namespace: entry.namespace,
						description: entry.description,
						documentCount: entry.documentCount,
						memoryCount: entry.memoryCount,
						updatedAt: entry.updatedAt,
					})),
				)

				if (spaces.length === 0 && pagination.currentPage > 1) {
					return {
						content: [
							textContent(
								`No spaces on page ${pagination.currentPage} (${pagination.totalPages} page${pagination.totalPages === 1 ? "" : "s"} total).`,
							),
						],
						structuredContent: { spaces, count: 0, pagination },
					}
				}

				if (spaces.length === 0) {
					return {
						content: [
							textContent(
								await deps
									.getSession()
									.then(emptySpacesMessage, () => "No spaces found."),
							),
						],
						structuredContent: { spaces, count: 0, pagination },
					}
				}

				const lines = spaces.map(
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
						`More available - call list_spaces with page: ${pagination.currentPage + 1}.`,
					)
				}

				return {
					content: [textContent(parts.join("\n"))],
					structuredContent: { spaces, count: spaces.length, pagination },
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
