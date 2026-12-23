/**
 * Mastra Processors for Supermemory Integration
 *
 * This module provides input and output processors for Mastra agents that enable:
 * - Memory injection: Fetches relevant user memories before LLM calls
 * - Conversation saving: Persists conversations to Supermemory after responses
 *
 * Processors integrate with Mastra's processor pipeline:
 * - InputProcessor runs before the LLM call, adding the profile to the system messages and
 *   search results to the user's turn
 * - OutputProcessor runs after the LLM responds, optionally saving the conversation
 *
 * @module
 */

import {
	createLogger,
	normalizeBaseUrl,
	validateApiKey,
	buildTurnRecall,
	replaceMemoryContext,
	requestId,
	resolveRequestNamespace,
	scopedConversationKey,
	stripMemoryContext,
	turnKey,
	turnKeys,
	withTurnMemory,
	wrapMemoryContext,
	TurnMemoryByConversation,
	type Logger,
	type MemoryMode,
	type PromptTemplate,
} from "../shared"
import {
	addConversation,
	type ConversationMessage,
} from "../conversations-client"
import {
	MASTRA_RESOURCE_ID_KEY,
	MASTRA_THREAD_ID_KEY,
} from "@mastra/core/request-context"
import type {
	SupermemoryMastraOptions,
	Processor,
	ProcessInputArgs,
	ProcessInputResult,
	ProcessOutputResultArgs,
	MastraDBMessage,
	MessageList,
	RequestContext,
} from "./types"

/**
 * Internal context shared between input and output processors.
 */
interface ProcessorContext {
	/** Fixed namespace; when undefined, memory is scoped to the requesting user. */
	namespace?: string
	id: string
	apiKey: string
	baseUrl: string
	mode: MemoryMode
	addMemory: "always" | "never"
	logger: Logger
	promptTemplate?: PromptTemplate
}

/**
 * Creates the shared processor context from options.
 */
function createProcessorContext(
	options: SupermemoryMastraOptions,
): ProcessorContext {
	const apiKey = validateApiKey(options.apiKey)
	const baseUrl = normalizeBaseUrl(options.baseUrl)
	const logger = createLogger(options.verbose ?? false)

	return {
		namespace: options.namespace,
		id: options.id,
		apiKey,
		baseUrl,
		mode: options.mode ?? "profile",
		addMemory: options.addMemory ?? "always",
		logger,
		promptTemplate: options.promptTemplate,
	}
}

/**
 * Where one request's memories live.
 */
interface RequestScope {
	namespace: string
	id: string
}

/**
 * Gets the conversation id from RequestContext (if provided) or falls back to the configured
 * id. A per-request thread ID takes precedence, to support per-conversation IDs in server
 * setups.
 */
function getEffectiveId(
	ctx: ProcessorContext,
	requestContext?: RequestContext,
): string {
	// Per-request thread ID takes precedence over construction-time id
	if (requestContext) {
		const threadId = requestContext.get(MASTRA_THREAD_ID_KEY) as
			| string
			| undefined
		if (threadId) {
			return threadId
		}
	}
	// Fall back to construction-time id
	return ctx.id
}

/**
 * Reads the requesting user and thread the way Mastra does: the reserved RequestContext keys
 * first, then the resourceId and threadId the agent call was given (`memory.resource` and
 * `memory.thread`), which Mastra keeps on the MessageList.
 */
function getRequestIds(
	requestContext?: RequestContext,
	messageList?: MessageList,
): { resourceId?: string; threadId?: string } {
	let resourceId = requestId(requestContext?.get(MASTRA_RESOURCE_ID_KEY))
	let threadId = requestId(requestContext?.get(MASTRA_THREAD_ID_KEY))
	if ((resourceId === undefined || threadId === undefined) && messageList) {
		const memoryInfo =
			typeof messageList.serialize === "function"
				? messageList.serialize().memoryInfo
				: undefined
		resourceId ??= requestId(memoryInfo?.resourceId)
		threadId ??= requestId(memoryInfo?.threadId)
	}
	return { resourceId, threadId }
}

/**
 * Resolves the namespace and conversation id for one request, or undefined when the request
 * should get no memory.
 *
 * With a configured `namespace`, nothing varies by user: the namespace is used as given and the
 * conversation id is the RequestContext thread or the configured `id`. Without one, memory is
 * scoped to the requesting user and their thread; a request that names no user is skipped.
 */
async function getRequestScope(
	ctx: ProcessorContext,
	requestContext?: RequestContext,
	messageList?: MessageList,
): Promise<RequestScope | undefined> {
	if (ctx.namespace !== undefined) {
		return {
			namespace: ctx.namespace,
			id: getEffectiveId(ctx, requestContext),
		}
	}
	const { resourceId, threadId } = getRequestIds(requestContext, messageList)
	const namespace = await resolveRequestNamespace({ userId: resourceId })
	if (namespace === undefined) return undefined
	return { namespace, id: threadId ?? ctx.id }
}

const messageText = (message: MastraDBMessage): string => {
	const { parts, content } = message.content
	if (Array.isArray(parts) && parts.length > 0) {
		return parts
			.flatMap((part) =>
				part.type === "text" && typeof part.text === "string"
					? [part.text]
					: [],
			)
			.join(" ")
	}
	return typeof content === "string" ? content : ""
}

const withMessageMemory = (
	message: MastraDBMessage,
	memories: string,
): MastraDBMessage => {
	const { parts, content } = message.content
	const textParts =
		Array.isArray(parts) && parts.length > 0
			? parts
			: [
					{
						type: "text" as const,
						text: typeof content === "string" ? content : "",
					},
				]
	return {
		...message,
		content: {
			...message.content,
			parts: withTurnMemory(textParts, memories) as typeof parts,
		},
	}
}

/**
 * Input processor that adds memories to the prompt before LLM calls.
 *
 * This processor runs once at the start of agent execution (processInput):
 * - The profile ("profile" and "full" modes) is fetched once per conversation and appended to the
 *   first system message (the agent instructions) as a separate block, or added as a system
 *   message when there is none. It stays byte-identical on every call.
 * - Search results ("query" and "full" modes) are appended to the user message they were
 *   retrieved for, and earlier messages keep the block they first received.
 * - A failed or timed-out fetch is retried on the next user message.
 *
 * @example
 * ```typescript
 * import { Agent } from "@mastra/core/agent"
 * import { SupermemoryInputProcessor } from "@supermemory/tools/mastra"
 * import { openai } from "@ai-sdk/openai"
 *
 * const agent = new Agent({
 *   id: "my-agent",
 *   name: "My Agent",
 *   model: openai("gpt-4o"),
 *   inputProcessors: [
 *     new SupermemoryInputProcessor({
 *       namespace: "user-123",
 *       id: "conv-456",
 *       mode: "full",
 *       verbose: true,
 *     }),
 *   ],
 * })
 * ```
 */
export class SupermemoryInputProcessor implements Processor {
	readonly id = "supermemory-input"
	readonly name = "Supermemory Memory Injection"

	private ctx: ProcessorContext
	private turns = new TurnMemoryByConversation()

	constructor(options: SupermemoryMastraOptions) {
		this.ctx = createProcessorContext(options)
	}

	async processInput(args: ProcessInputArgs): Promise<ProcessInputResult> {
		const { messages, messageList, requestContext, systemMessages } = args

		const users = messages.filter((message) => message.role === "user")
		const latest = users.at(-1)
		if (!latest) return messageList

		const keys = turnKeys(messages, (message) => ({
			role: message.role,
			text: messageText(message),
		}))
		const scope = await getRequestScope(this.ctx, requestContext, messageList)
		if (!scope) {
			this.ctx.logger.debug("No user for this request; skipping memory")
			return messageList
		}
		const memory = this.turns.for(
			scopedConversationKey(scope.namespace, scope.id),
		)
		const query = turnKey(messageText(latest))
		await memory.recall(
			keys.get(latest) as string,
			buildTurnRecall({
				namespace: scope.namespace,
				query,
				mode: this.ctx.mode,
				baseUrl: this.ctx.baseUrl,
				apiKey: this.ctx.apiKey,
				source: "tools-mastra",
				logger: this.ctx.logger,
				promptTemplate: this.ctx.promptTemplate,
			}),
		)

		const blocks = await Promise.all(
			messages.map((message) => {
				const key = keys.get(message)
				return key === undefined ? undefined : memory.get(key)
			}),
		)
		const profile = wrapMemoryContext(memory.profile)
		if (!profile && blocks.every((block) => !block)) return messageList
		const system = systemMessages.findIndex(
			(message) =>
				message.role === "system" && typeof message.content === "string",
		)
		return {
			messages: messages.map((message, index) => {
				const block = blocks[index]
				return block === undefined ? message : withMessageMemory(message, block)
			}),
			systemMessages:
				system === -1
					? profile
						? [...systemMessages, { role: "system" as const, content: profile }]
						: systemMessages
					: systemMessages.map((message, index) =>
							index === system
								? ({
										...message,
										content: replaceMemoryContext(
											message.content as string,
											memory.profile,
										),
									} as (typeof systemMessages)[number])
								: message,
						),
		}
	}
}

/**
 * Output processor that saves conversations to Supermemory after generation completes.
 *
 * This processor runs once after generation completes (processOutputResult).
 * When addMemory is set to "always", it appends the new turn to the conversation's
 * document in Supermemory.
 *
 * @example
 * ```typescript
 * import { Agent } from "@mastra/core/agent"
 * import { SupermemoryOutputProcessor } from "@supermemory/tools/mastra"
 * import { openai } from "@ai-sdk/openai"
 *
 * const agent = new Agent({
 *   id: "my-agent",
 *   name: "My Agent",
 *   model: openai("gpt-4o"),
 *   outputProcessors: [
 *     new SupermemoryOutputProcessor({
 *       namespace: "user-123",
 *       id: "conv-456",
 *       addMemory: "always",
 *     }),
 *   ],
 * })
 * ```
 */
export class SupermemoryOutputProcessor implements Processor {
	readonly id = "supermemory-output"
	readonly name = "Supermemory Conversation Save"

	private ctx: ProcessorContext

	constructor(options: SupermemoryMastraOptions) {
		this.ctx = createProcessorContext(options)
	}

	// `messages` is only the response; persisted input keeps the user's turn even after a tool approval.
	async processOutputResult(
		args: ProcessOutputResultArgs,
	): Promise<MastraDBMessage[]> {
		const { messages, messageList, requestContext } = args

		if (this.ctx.addMemory !== "always") {
			return messages
		}

		try {
			const scope = await getRequestScope(this.ctx, requestContext, messageList)
			if (!scope) {
				this.ctx.logger.debug("No user for this request; skipping save")
				return messages
			}

			const input = messageList.getPersisted.input.db()
			const lastReply = input.map((msg) => msg.role).lastIndexOf("assistant")
			const conversationMessages = this.convertToConversationMessages([
				...input.slice(lastReply + 1),
				...messages,
			])

			if (conversationMessages.length === 0) {
				this.ctx.logger.debug("No messages to save")
				return messages
			}

			const response = await addConversation({
				id: scope.id,
				messages: conversationMessages,
				namespace: scope.namespace,
				apiKey: this.ctx.apiKey,
				baseUrl: this.ctx.baseUrl,
				source: "tools-mastra",
			})

			this.ctx.logger.info("Conversation saved successfully", {
				namespace: scope.namespace,
				id: scope.id,
				messageCount: conversationMessages.length,
				responseId: response.id,
			})
		} catch (error) {
			this.ctx.logger.error("Error saving conversation", {
				error: error instanceof Error ? error.message : "Unknown error",
			})
		}

		return messages
	}

	// Parts win over content.content, which other processors can leave stale.
	private convertToConversationMessages(
		messages: MastraDBMessage[],
	): ConversationMessage[] {
		const result: ConversationMessage[] = []

		for (const msg of messages) {
			const { role, content } = msg
			if (role !== "user" && role !== "assistant") {
				continue
			}

			if (Array.isArray(content.parts) && content.parts.length > 0) {
				const textParts = content.parts
					.filter(
						(part): part is { type: "text"; text: string } =>
							part.type === "text" &&
							"text" in part &&
							typeof part.text === "string",
					)
					.map((part) => ({
						type: "text" as const,
						text: stripMemoryContext(part.text),
					}))
					.filter((part) => part.text)

				if (textParts.length > 0) {
					result.push({ role, content: textParts })
				}
			} else if (typeof content.content === "string" && content.content) {
				result.push({ role, content: stripMemoryContext(content.content) })
			}
		}

		return result
	}
}

/**
 * Creates a Supermemory input processor for memory injection.
 *
 * @param options - Configuration options: the required id, and an optional namespace (omit it to scope memory to each request's user)
 * @returns Configured SupermemoryInputProcessor instance
 *
 * @example
 * ```typescript
 * import { Agent } from "@mastra/core/agent"
 * import { createSupermemoryProcessor } from "@supermemory/tools/mastra"
 * import { openai } from "@ai-sdk/openai"
 *
 * const processor = createSupermemoryProcessor({
 *   namespace: "user-123",
 *   id: "conv-456",
 *   mode: "full",
 *   verbose: true,
 * })
 *
 * const agent = new Agent({
 *   id: "my-agent",
 *   name: "My Agent",
 *   model: openai("gpt-4o"),
 *   inputProcessors: [processor],
 * })
 * ```
 */
export function createSupermemoryProcessor(
	options: SupermemoryMastraOptions,
): SupermemoryInputProcessor {
	return new SupermemoryInputProcessor(options)
}

/**
 * Creates a Supermemory output processor for saving conversations.
 *
 * @param options - Configuration options: the required id, and an optional namespace (omit it to scope memory to each request's user)
 * @returns Configured SupermemoryOutputProcessor instance
 *
 * @example
 * ```typescript
 * import { Agent } from "@mastra/core/agent"
 * import { createSupermemoryOutputProcessor } from "@supermemory/tools/mastra"
 * import { openai } from "@ai-sdk/openai"
 *
 * const processor = createSupermemoryOutputProcessor({
 *   namespace: "user-123",
 *   id: "conv-456",
 *   addMemory: "always",
 * })
 *
 * const agent = new Agent({
 *   id: "my-agent",
 *   name: "My Agent",
 *   model: openai("gpt-4o"),
 *   outputProcessors: [processor],
 * })
 * ```
 */
export function createSupermemoryOutputProcessor(
	options: SupermemoryMastraOptions,
): SupermemoryOutputProcessor {
	return new SupermemoryOutputProcessor(options)
}

/**
 * Creates both input and output processors with shared configuration.
 *
 * Use this when you want both memory injection and conversation saving
 * with consistent settings across both processors.
 *
 * @param options - Configuration options shared by both processors
 * @returns Object containing both input and output processors
 *
 * @example
 * ```typescript
 * import { Agent } from "@mastra/core/agent"
 * import { createSupermemoryProcessors } from "@supermemory/tools/mastra"
 * import { openai } from "@ai-sdk/openai"
 *
 * const { input, output } = createSupermemoryProcessors({
 *   namespace: "user-123",
 *   id: "conv-456",
 *   mode: "full",
 *   addMemory: "always",
 * })
 *
 * const agent = new Agent({
 *   id: "my-agent",
 *   name: "My Agent",
 *   model: openai("gpt-4o"),
 *   inputProcessors: [input],
 *   outputProcessors: [output],
 * })
 * ```
 */
export function createSupermemoryProcessors(
	options: SupermemoryMastraOptions,
): {
	input: SupermemoryInputProcessor
	output: SupermemoryOutputProcessor
} {
	return {
		input: new SupermemoryInputProcessor(options),
		output: new SupermemoryOutputProcessor(options),
	}
}
