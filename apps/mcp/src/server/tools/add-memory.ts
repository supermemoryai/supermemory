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

export const memoryMetadataSchema = z
	.record(
		z.string(),
		z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
	)
	.optional()
	.describe("Optional metadata to attach to the saved memory")

// Loose input so a pre-v5 action such as "forget" fails loudly instead of being stripped and saved.
export function register(deps: ToolDeps) {
	const inputSchema = z.looseObject({
		content: z
			.string()
			.max(200000, "Content exceeds maximum length")
			.describe(
				"The information to save, written as plain statements of fact about the user or their work",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
		metadata: memoryMetadataSchema,
	})

	deps.server.registerTool(
		"add_memory",
		{
			title: "Save Memory",
			description:
				"Save information the user has shared (facts, preferences, decisions, project details) to their Supermemory so it can be recalled in later conversations. Each call adds a new document to the user's ACTIVE space and never changes or deletes existing memories. Memories are extracted in the background, so they may take a moment to show up in search. Pass namespace only to override the active space. To remove outdated information, use forget_memory.",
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

				const result = await client.createMemory(args.content, args.metadata)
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
