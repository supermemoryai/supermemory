import {
	CLIENT_CAPABILITIES_META_KEY,
	type CallToolResult,
	type InputRequiredResult,
	inputRequired,
	inputResponse,
	type ServerContext,
} from "@modelcontextprotocol/server"
import { z } from "zod"
import type { ForgetCandidate, SupermemoryClient } from "../client"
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
const CONFIRM_KEY = "confirm_forget"

type ForgetArgs = {
	ids?: string[]
	content?: string
	confirm?: boolean
	namespace?: string
	containerTag?: string
}

type ForgetStatus =
	| "forgotten"
	| "confirmation_required"
	| "cancelled"
	| "not_found"

function forgetResult(
	namespace: string,
	status: ForgetStatus,
	message: string,
	extra: Record<string, unknown> = {},
): CallToolResult {
	return {
		content: [textContent(message)],
		structuredContent: withLegacyNamespace({
			action: "forget" as const,
			success: status === "forgotten",
			namespace,
			message,
			status,
			...extra,
		}),
	}
}

// Stateless legacy requests cannot receive elicitation, so they use explicit two-call confirmation.
function canElicit(context: ServerContext | undefined): boolean {
	const envelope = context?.mcpReq?.envelope
	if (!envelope) return false
	const capabilities = Reflect.get(envelope, CLIENT_CAPABILITIES_META_KEY)
	if (!capabilities || typeof capabilities !== "object") return false
	const elicitation = Reflect.get(capabilities, "elicitation")
	return Boolean(
		elicitation &&
			typeof elicitation === "object" &&
			(Reflect.get(elicitation, "form") !== undefined ||
				Reflect.get(elicitation, "url") === undefined),
	)
}

async function loadPending(
	client: SupermemoryClient,
	ids: string[],
): Promise<ForgetCandidate[]> {
	const memories = await Promise.all(ids.map((id) => client.getMemory(id)))
	return memories.filter((m): m is ForgetCandidate => m !== null)
}

function askToConfirm(
	pending: ForgetCandidate[],
	namespace: string,
	requestState: string,
): InputRequiredResult {
	const what =
		pending.length === 1 ? "this memory" : `these ${pending.length} memories`
	const list = pending.map((m) => `- "${m.memory}"`).join("\n")
	return inputRequired({
		inputRequests: {
			[CONFIRM_KEY]: inputRequired.elicit({
				message: `Forget ${what} from "${namespace}"?\n\n${list}`,
				requestedSchema: {
					type: "object",
					properties: {
						confirm: {
							type: "boolean",
							title: `Yes, forget ${what}`,
						},
					},
					required: ["confirm"],
				},
			}),
		},
		requestState,
	})
}

async function forgetIds(deps: ToolDeps, namespace: string, ids: string[]) {
	const result = await deps.getClient(namespace).forgetByIds(ids)
	const lines = result.forgotten.map((m) => `- ${m.id}: "${m.memory}"`)
	for (const e of result.errors)
		lines.push(`- ${e.id}: not forgotten (${e.error})`)
	const count = result.forgotten.length
	const head =
		count > 0
			? `Forgot ${count} memor${count === 1 ? "y" : "ies"}.`
			: "No memories were forgotten."
	return forgetResult(
		result.namespace,
		count > 0 ? "forgotten" : "not_found",
		[head, ...lines].join("\n"),
		{
			id: result.forgotten[0]?.id,
			forgotten: result.forgotten,
			errors: result.errors,
		},
	)
}

async function confirmThenForget(
	deps: ToolDeps,
	namespace: string,
	ids: string[],
	confirmed: boolean,
	context: ServerContext | undefined,
) {
	const client = deps.getClient(namespace)
	if (canElicit(context)) {
		const state = JSON.stringify([...ids].sort())
		const answer = inputResponse(context?.mcpReq.inputResponses, CONFIRM_KEY)
		if (
			answer.kind !== "elicit" ||
			context?.mcpReq.requestState?.() !== state
		) {
			const pending = await loadPending(client, ids)
			if (pending.length === 0) {
				return forgetResult(
					namespace,
					"not_found",
					"Nothing was forgotten. No matching memory found.",
				)
			}
			return askToConfirm(pending, namespace, state)
		}
		if (answer.action !== "accept" || answer.content?.confirm !== true) {
			return forgetResult(
				namespace,
				"cancelled",
				"The user chose to keep these memories. Nothing was forgotten.",
			)
		}
		return forgetIds(deps, namespace, ids)
	}

	if (confirmed) return forgetIds(deps, namespace, ids)

	const pending = await loadPending(client, ids)
	if (pending.length === 0) {
		return forgetResult(
			namespace,
			"not_found",
			"Nothing was forgotten. No matching memory found.",
		)
	}
	const lines = pending.map((m) => `- ${m.id}: "${m.memory}"`)
	const idList = JSON.stringify(pending.map((m) => m.id))
	return forgetResult(
		namespace,
		"confirmation_required",
		[
			"Nothing was forgotten yet. Show the user these memories and ask whether to forget them:",
			...lines,
			`Only if they say yes, call forget_memory again with ids ${idList} and confirm: true.`,
		].join("\n"),
		{ pending },
	)
}

export async function forgetMemory(
	deps: ToolDeps,
	args: ForgetArgs,
	context?: ServerContext,
): Promise<CallToolResult | InputRequiredResult> {
	try {
		const namespace = await deps.resolveNamespace(namespaceArg(args))
		if (args.ids !== undefined) {
			const ids = [...new Set(args.ids.map((id) => id.trim()))]
			if (ids.length === 0 || ids.length > MAX_IDS || ids.some((id) => !id)) {
				throw new Error(`Pass between 1 and ${MAX_IDS} nonempty memory IDs.`)
			}
			return await confirmThenForget(
				deps,
				namespace,
				ids,
				args.confirm === true,
				context,
			)
		}

		const content = args.content
		if (!content?.trim()) {
			return forgetResult(
				namespace,
				"not_found",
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
		if (exact) {
			return await confirmThenForget(
				deps,
				namespace,
				[exact.id],
				false,
				context,
			)
		}

		if (candidates.length === 0) {
			return forgetResult(
				namespace,
				"not_found",
				"Nothing was forgotten. No matching memory found.",
				{ candidates },
			)
		}
		const lines = candidates.map(
			(c) => `- ${c.id} [${(c.similarity * 100).toFixed(0)}%] ${c.text}`,
		)
		return forgetResult(
			namespace,
			"not_found",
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
				"Forget extracted memories, not source documents. Use memory IDs from search_memory or list_memories in the same space. Without an ID, pass content: an exact match among the closest memories is proposed for forgetting; otherwise nothing is forgotten and matching candidates are returned for review. Forgetting always needs the user's confirmation: clients that support elicitation show the user a confirmation prompt; otherwise the first call only returns the memories, and you must show them to the user and call again with their ids and confirm: true once they agree. Pass namespace to override the active space.",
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
				confirm: z
					.boolean()
					.optional()
					.describe(
						"Set to true only after the user explicitly agreed to forget the memories with these ids",
					),
				namespace: optionalNamespaceSchema,
				...legacyNamespaceInput,
			}),
			outputSchema: forgetMemoryOutputSchema,
			annotations: DESTRUCTIVE_MEMORY_TOOL_ANNOTATIONS,
		},
		async (args, context) => forgetMemory(deps, args, context),
	)
}
