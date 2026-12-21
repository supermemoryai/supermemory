import { z } from "zod"
import { listSpacesOutputSchema } from "../../shared/types"
import { clipText } from "../format"
import { emptySpacesMessage } from "../space"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { pagingFields, withLegacyNamespaces } from "./compat"
import { capResult, textContent, type ToolDeps } from "./types"

const TOO_LARGE =
	"This page of spaces is too large to return. Call list_spaces again from page: 1 with a smaller limit, such as limit: 10."

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		page: z
			.number()
			.int()
			.min(1)
			.optional()
			.describe(
				"Page number (1-based). Always pass 1 on the first call, then pagination.currentPage + 1.",
			),
		limit: z
			.number()
			.int()
			.min(1)
			.max(50)
			.optional()
			.describe(
				"Spaces per page (default 50, max 50). Pass the same limit on every page.",
			),
	})

	deps.server.registerTool(
		"list_spaces",
		{
			title: "List Spaces",
			description:
				"List the spaces available to the user. Returns each space's key, description, document/memory counts, and last update. Use this first to resolve a named space before calling a space-aware tool, or when the user asks which space may contain something. The list is auto-filtered to spaces the user can access. Up to 50 spaces come back per page. Always include page: 1 on the FIRST call. If pagination is missing, repeat the call with page: 1. While pagination.currentPage is below pagination.totalPages, call again with page increased by one and the same limit.",
			inputSchema,
			outputSchema: listSpacesOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const paged = args.page !== undefined || args.limit !== undefined
				const { namespaces, pagination: page } = await deps
					.getClient()
					.listNamespacePage(args.page ?? 1, args.limit ?? 50)
				if (namespaces.some((entry) => !entry.namespace.isWellFormed())) {
					throw new Error(
						"The API returned a space key that is not valid text.",
					)
				}
				const pagination = {
					currentPage: page.currentPage,
					limit: page.limit ?? args.limit ?? 50,
					totalItems: page.totalItems,
					totalPages: page.totalPages,
				}
				const pageFields = pagingFields(
					paged,
					pagination.currentPage < pagination.totalPages,
					{ pagination },
				)

				if (namespaces.length === 0) {
					const text =
						pagination.currentPage > 1
							? `No spaces on page ${pagination.currentPage} (${pagination.totalPages} page${pagination.totalPages === 1 ? "" : "s"} total).`
							: await deps
									.getSession()
									.then(emptySpacesMessage, () => "No spaces found.")
					return capResult(
						{
							content: [textContent(text)],
							structuredContent: { spaces: [], count: 0, ...pageFields },
						},
						"No spaces found.",
					)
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
						description: entry.description && clipText(entry.description, 116),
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
					TOO_LARGE,
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
