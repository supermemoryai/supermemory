import { z } from "zod"
import { listSpacesOutputSchema } from "../../shared/types"
import { compactText } from "../format"
import { emptySpacesMessage } from "../space"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { withLegacyNamespaces } from "./compat"
import { capResults, textContent, type ToolDeps } from "./types"

const DESCRIPTION_BUDGETS = [Number.POSITIVE_INFINITY, 500, 0]

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		page: z
			.number()
			.int()
			.min(1)
			.optional()
			.describe(
				"Page number (1-based, default 1). Passing page or limit also returns pagination.",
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
				"List the spaces available to the user. Returns each space's key, description, document/memory counts, and last update. Use this first to resolve a named space before calling a space-aware tool, or when the user asks which space may contain something. The list is auto-filtered to spaces the user can access. Accounts with more spaces than one page return them over several pages: follow the page and limit named in the text.",
			inputSchema,
			outputSchema: listSpacesOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		capResults(
			deps,
			"This page of spaces is too large to return. Call list_spaces with a smaller limit, such as limit: 10.",
			async (args: z.infer<typeof inputSchema>) => {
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
					return [
						{
							content: [textContent(text)],
							structuredContent: { spaces: [], count: 0, ...pageFields },
						},
					]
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

				const resultFor = (descriptionChars: number) => {
					const spaces = withLegacyNamespaces(
						namespaces.map((entry) => ({
							namespace: entry.namespace,
							description:
								descriptionChars === 0
									? undefined
									: entry.description &&
											entry.description.length > descriptionChars
										? compactText(entry.description, descriptionChars)
										: entry.description,
							documentCount: entry.documentCount,
							memoryCount: entry.memoryCount,
							updatedAt: entry.updatedAt,
						})),
					)
					const note =
						descriptionChars === 0
							? ["", "Descriptions are left out to keep this result small."]
							: []
					return {
						content: [textContent([...parts, ...note].join("\n"))],
						structuredContent: { spaces, count: spaces.length, ...pageFields },
					}
				}

				return DESCRIPTION_BUDGETS.map(resultFor)
			},
		),
	)
}
