/**
 * Type definitions for Mastra integration.
 *
 * We import core types directly from @mastra/core to ensure perfect compatibility.
 * Custom types are only defined where @mastra/core doesn't export what we need.
 */

import type {
	PromptTemplate,
	MemoryMode,
	AddMemoryMode,
	MemoryPromptData,
} from "../shared"

// Re-export Mastra core types for consumers
export type {
	Processor,
	ProcessInputArgs,
	ProcessInputResult,
	ProcessOutputResultArgs,
	ProcessorMessageResult,
	InputProcessor,
	OutputProcessor,
} from "@mastra/core/processors"

export type {
	MastraDBMessage,
	MastraMessageContentV2,
	MessageList,
} from "@mastra/core/agent"

export type { RequestContext } from "@mastra/core/request-context"

/**
 * Configuration options for the Supermemory Mastra processor.
 */
export interface SupermemoryMastraOptions {
	/**
	 * Namespace for scoping memories. Required.
	 *
	 * When a request names its user (the `mastra__resourceId` RequestContext key, or
	 * `memory.resource` on the agent call), recall and capture use that user's namespace instead,
	 * so one agent instance can serve many users. This namespace is used for requests that name
	 * no user, and for every request when `sharedNamespace` is set.
	 */
	namespace: string
	/**
	 * Use `namespace` for every request, even when the request names a user. Set this when the
	 * agent's users deliberately share one memory space (for example a team or org namespace).
	 * Default: false.
	 */
	sharedNamespace?: boolean
	/** ID that groups messages into a single document for contextual memory generation. Required. */
	id: string
	/** Supermemory API key (falls back to SUPERMEMORY_API_KEY env var) */
	apiKey?: string
	/** Custom Supermemory API base URL */
	baseUrl?: string
	/**
	 * Memory retrieval mode (default: "profile"):
	 * - "profile": The user profile, fetched once per conversation, added to the system messages
	 * - "query": Search results for each user message, appended to that message
	 * - "full": Both: the profile once in the system messages, plus per-message search results
	 *
	 * The profile stays byte-identical on every call and earlier messages keep the block they
	 * first received. A failed or timed-out fetch is retried on the next user message.
	 */
	mode?: MemoryMode
	/** Memory persistence mode (default: "always") */
	addMemory?: AddMemoryMode
	/** Enable detailed logging of memory search and injection */
	verbose?: boolean
	/** Custom function to format the profile block and each search block; see {@link PromptTemplate} */
	promptTemplate?: PromptTemplate
}

export type { PromptTemplate, MemoryMode, AddMemoryMode, MemoryPromptData }
