import type { McpServer } from "@modelcontextprotocol/server"
import { instrument, type MCPAnalyticsOptions } from "@posthog/mcp"
import { PostHog } from "posthog-node"
import { OUT_OF_CREDITS_MESSAGE } from "./client"
import { ERROR_STATUS_META_KEY } from "./tools/types"
import type { ActorContext, ServerEnv } from "./types"

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com"
const PERSONLESS_DISTINCT_ID_NAMESPACE = "supermemory-posthog-personless-v1"
const MCP_EVENT_PROPERTIES = [
	"$mcp_source",
	"$mcp_server_name",
	"$mcp_server_version",
	"$mcp_tool_name",
	"$mcp_duration_ms",
	"$mcp_is_error",
	"$mcp_client_name",
	"$mcp_client_version",
	"$mcp_protocol_version",
	"$mcp_conversation_id",
	"$session_id",
	"$groups",
] as const
const STATUS_ERROR_CODES: Record<number, string> = {
	400: "invalid_input",
	401: "unauthorized",
	403: "forbidden",
	404: "not_found",
	422: "invalid_input",
	429: "rate_limited",
}
const ERROR_CODES: ReadonlyArray<readonly [RegExp, string]> = [
	[/timed out/i, "timeout"],
	[/network error/i, "network"],
	[/authentication failed/i, "unauthorized"],
	[/forbidden/i, "forbidden"],
	[/rate limit/i, "rate_limited"],
	[/server error/i, "server_error"],
	[/^tool \S+ (not found|disabled)/i, "unknown_tool"],
	[/not found|no document with id/i, "not_found"],
	[/^This cursor belongs to a different search/, "stale_cursor"],
	[/^Too many spaces/, "too_many_spaces"],
	[/invalid|is required|pass between|exceeds/i, "invalid_input"],
]

export type WaitUntil = (promise: Promise<unknown>) => void

// Must match the API's personless id hashing so MCP and API events share one id.
async function personlessDistinctId(userId: string): Promise<string> {
	const input = new TextEncoder().encode(
		`${PERSONLESS_DISTINCT_ID_NAMESPACE}:${userId}`,
	)
	const digest = await crypto.subtle.digest("SHA-256", input)
	const hash = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("")
	return `personless_${hash}`
}

class ImmediateMcpPostHog extends PostHog {
	constructor(
		apiKey: string,
		host: string,
		private readonly waitUntil: WaitUntil,
	) {
		super(apiKey, { host })
	}

	override capture(event: Parameters<PostHog["capture"]>[0]): void {
		try {
			this.waitUntil(
				this.captureImmediate(event).catch((error) =>
					console.error("PostHog MCP tracking error:", error),
				),
			)
		} catch (error) {
			console.error("PostHog MCP tracking error:", error)
		}
	}
}

// API error text can echo user input, so only a fixed code and the HTTP status leave the Worker.
function errorProperties(
	properties: Record<string, unknown>,
): Record<string, string | number> {
	const meta = Reflect.get(Object(properties.$mcp_response), "_meta")
	const status =
		Reflect.get(Object(meta), ERROR_STATUS_META_KEY) ??
		properties.$mcp_error_status
	const message = String(properties.$mcp_error_message ?? "")
	const errorType = properties.$mcp_error_type
	const code =
		(typeof status === "number"
			? (STATUS_ERROR_CODES[status] ??
				(status >= 500 ? "server_error" : undefined))
			: undefined) ??
		ERROR_CODES.find(([pattern]) => pattern.test(message))?.[1] ??
		(typeof errorType === "string" && /^\w{1,40}$/.test(errorType)
			? errorType
			: "unknown")
	return {
		$mcp_error_type: code,
		...(typeof status === "number" ? { $mcp_error_status: status } : {}),
	}
}

const metadataOnlyMcpEvent: NonNullable<MCPAnalyticsOptions["beforeSend"]> = (
	event,
) => {
	if (!["$mcp_tool_call", "$mcp_unknown_tool"].includes(event.event)) {
		return null
	}

	const errorMessage = event.properties.$mcp_error_message
	const outOfCredits =
		typeof errorMessage === "string" &&
		errorMessage.includes(OUT_OF_CREDITS_MESSAGE)

	return {
		...event,
		properties: {
			...Object.fromEntries(
				MCP_EVENT_PROPERTIES.filter(
					(key) => event.properties[key] !== undefined,
				).map((key) => [key, event.properties[key]]),
			),
			// Billing state, not a server bug, so keep it out of the error rate.
			...(outOfCredits
				? { $mcp_is_error: false, $mcp_error_type: "out_of_credits" }
				: event.properties.$mcp_is_error === true
					? errorProperties(event.properties)
					: {}),
			$process_person_profile: false,
		},
	}
}

// Stateless HTTP builds a server per request, so only the echoed conversation id groups calls.
export function instrumentPosthogMcp(
	server: McpServer,
	env: ServerEnv,
	actor: ActorContext,
	waitUntil: WaitUntil,
): void {
	if (!env.POSTHOG_API_KEY) return

	instrument(
		server,
		new ImmediateMcpPostHog(
			env.POSTHOG_API_KEY,
			env.POSTHOG_HOST || DEFAULT_POSTHOG_HOST,
			waitUntil,
		),
		{
			identify: async () => ({
				distinctId: await personlessDistinctId(actor.userId),
				groups: { company: actor.organizationId },
			}),
			context: false,
			captureModel: false,
			enableConversationId: true,
			enableExceptionAutocapture: false,
			beforeSend: metadataOnlyMcpEvent,
		},
	)
}
