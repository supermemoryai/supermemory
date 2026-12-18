/**
 * Per-request user scope for agents that serve several users from one instance.
 *
 * Mastra and VoltAgent pass the requesting user on each call. Recall and capture use that
 * user's namespace, so one shared agent never mixes users' memories.
 */

const INVALID_RUN = /[^a-zA-Z0-9_:-]+/g
const EDGE_UNDERSCORES = /^_+|_+$/g
// The characters Python's str.strip() removes, so IDs map exactly as in the LiveKit plugin.
const WHITESPACE = String.raw`[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`
const EDGE_WHITESPACE = new RegExp(`^${WHITESPACE}+|${WHITESPACE}+$`, "g")
const MAX_LENGTH = 100
const DIGEST_LENGTH = 8

const shortDigest = async (value: string): Promise<string> => {
	const bytes = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
	)
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"))
		.join("")
		.slice(0, DIGEST_LENGTH)
}

/**
 * Maps a user ID onto a namespace. A valid namespace (letters, numbers, `_`, `-`, `:`, up to
 * 100 characters) is used as it is. Any other ID is sanitized and given a short hash of the
 * original, so two different IDs never share a namespace. This is the mapping the LiveKit
 * plugin uses, so one user gets the same namespace in every integration.
 */
export async function userNamespace(userId: string): Promise<string> {
	const raw = userId.replace(EDGE_WHITESPACE, "")
	if (!raw) throw new Error("user ID is empty")

	const cleaned =
		raw.replace(INVALID_RUN, "_").replace(EDGE_UNDERSCORES, "") || "id"
	if (cleaned === raw && cleaned.length <= MAX_LENGTH) return cleaned

	const digest = await shortDigest(raw)
	const head =
		cleaned
			.slice(0, MAX_LENGTH - DIGEST_LENGTH - 1)
			.replace(EDGE_UNDERSCORES, "") || "id"
	return `${head}_${digest}`.slice(0, MAX_LENGTH)
}

/** Reads a user or conversation ID, ignoring anything that is not a non-blank string. */
export function requestId(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined
}

/**
 * The namespace for one request. A configured `namespace` is used exactly as given. Without
 * one, memory is scoped to the requesting user; when the request names no user this returns
 * `undefined`, so callers skip memory instead of reading or writing a shared namespace.
 */
export async function resolveRequestNamespace(options: {
	namespace?: string
	userId?: unknown
}): Promise<string | undefined> {
	if (options.namespace !== undefined) return options.namespace
	const userId = requestId(options.userId)
	return userId === undefined ? undefined : userNamespace(userId)
}

/** Keys per-conversation state by namespace too, so two users never share an entry. */
export function scopedConversationKey(
	namespace: string,
	conversationId: string,
): string {
	return JSON.stringify([namespace, conversationId])
}
