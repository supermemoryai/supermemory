import { z } from "zod"
import type { SupersededMemory } from "../client"
import { optionalNamespaceSchema } from "../namespace"
import { DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS } from "./annotations"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { forgetMemoryOutputSchema } from "./output-schemas"
import { textContent, type ToolDeps } from "./types"

const MAX_IDS = 100
const CANDIDATE_LIMIT = 5

type ForgetArgs = {
	ids?: string[]
	content?: string
	namespace?: string
	containerTag?: string
}

function forgetResult(
	namespace: string,
	success: boolean,
	message: string,
	extra: Record<string, unknown> = {},
) {
	return {
		content: [textContent(message)],
		structuredContent: withLegacyNamespace({
			action: "forget" as const,
			success,
			namespace,
			message,
			...extra,
		}),
	}
}

// Cached released schemas reject new keys, so the latest ID travels in the error text.
function supersededError({ latestMemoryId }: SupersededMemory) {
	return latestMemoryId
		? `a newer version of this memory exists; latest memory ID: ${latestMemoryId}`
		: "a newer version replaced this memory, and no version of it is live now"
}

async function forgetIds(deps: ToolDeps, namespace: string, ids: string[]) {
	const result = await deps.getClient(namespace).forgetByIds(ids)
	const supersededErrors = new Map(
		result.superseded.map((memory) => [memory.id, supersededError(memory)]),
	)
	const errors = result.errors.map(({ id, error }) => ({
		id,
		error: supersededErrors.get(id) ?? error,
	}))
	const lines = result.forgotten.map((m) => `- ${m.id}: "${m.memory}"`)
	for (const e of errors) lines.push(`- ${e.id}: not forgotten (${e.error})`)
	if (result.superseded.some((memory) => memory.latestMemoryId))
		lines.push(
			"To forget the current version, call forget_memory with the latest memory ID.",
		)
	const count = result.forgotten.length
	const head =
		count > 0
			? `Forgot ${count} memor${count === 1 ? "y" : "ies"}.`
			: "No memories were forgotten."
	return forgetResult(
		result.namespace,
		count > 0,
		[head, ...lines].join("\n"),
		{
			id: result.forgotten[0]?.id,
			forgotten: result.forgotten,
			errors,
		},
	)
}

export async function forgetMemory(deps: ToolDeps, args: ForgetArgs) {
	try {
		const namespace = await deps.resolveNamespace(namespaceArg(args))
		if (args.ids !== undefined) {
			const ids = [...new Set(args.ids.map((id) => id.trim()))]
			if (ids.length === 0 || ids.length > MAX_IDS || ids.some((id) => !id)) {
				throw new Error(`Pass between 1 and ${MAX_IDS} nonempty memory IDs.`)
			}
			return await forgetIds(deps, namespace, ids)
		}

		const content = args.content
		if (!content?.trim()) {
			return forgetResult(
				namespace,
				false,
				"Pass ids (from search_memory) to forget memories.",
			)
		}

		const { results } = await deps
			.getClient(namespace)
			.search(content, "memories", CANDIDATE_LIMIT)
		const candidates = results.map(({ id, text, similarity }) => ({
			id,
			text,
			similarity,
		}))
		const exact = candidates.find((c) => c.text === content)
		if (exact) return await forgetIds(deps, namespace, [exact.id])

		if (candidates.length === 0) {
			return forgetResult(
				namespace,
				false,
				"Nothing was forgotten. No matching memory found.",
				{ candidates },
			)
		}
		const lines = candidates.map(
			(c) => `- ${c.id} [${(c.similarity * 100).toFixed(0)}%] ${c.text}`,
		)
		return forgetResult(
			namespace,
			false,
			[
				"Nothing was forgotten yet. Closest memories:",
				...lines,
				"Call forget_memory again with the ids to forget.",
			].join("\n"),
			{ candidates },
		)
	} catch (error) {
		return deps.errorResult(error)
	}
}

export function register(deps: ToolDeps) {
	deps.server.registerTool(
		"forget_memory",
		{
			title: "Forget Memory",
			description:
				"Forget extracted memories, not source documents. Use memory IDs from search_memory or list_memories in the same space. Without an ID, pass content: an exact match among the closest memories is forgotten; otherwise nothing is forgotten and matching candidates are returned for review. Pass namespace to override the active space.",
			inputSchema: z.object({
				ids: z
					.array(z.string().trim().min(1))
					.min(1)
					.max(MAX_IDS)
					.optional()
					.describe(
						"Memory IDs from search_memory or list_memories, never document IDs",
					),
				content: z
					.string()
					.max(200000, "Content exceeds maximum length")
					.optional()
					.describe(
						"Text of the memory to forget. Used only when ids is not given.",
					),
				namespace: optionalNamespaceSchema,
				...legacyNamespaceInput,
			}),
			outputSchema: forgetMemoryOutputSchema,
			annotations: DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS,
		},
		async (args) => forgetMemory(deps, args),
	)
}
