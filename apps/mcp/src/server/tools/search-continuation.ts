import { RANKED_TOP_K } from "../client"

const CURSOR_VERSION = 1
const PREFIX = /^[A-Za-z0-9_-]{11}$/
export const STALE_CURSOR =
	"This cursor belongs to a different search. Pass the same query, searchMode, namespace and filter as the search that returned it, or search again without cursor."

export interface ContinuationState {
	limit: number
	offset: number
	prefix: string
	binding: string
}

function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "")
}

async function digest(value: unknown, bytes: number): Promise<string> {
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(value)),
	)
	return toBase64Url(new Uint8Array(hash).slice(0, bytes))
}

export function searchBinding(parts: unknown[]): Promise<string> {
	return digest(parts, 16)
}

// Fingerprints the results already shown, so a continuation can tell when re-ranking moved them.
export function rankPrefix(ids: string[]): Promise<string> {
	return digest(ids, 8)
}

export function encodeCursor(state: ContinuationState): string {
	const payload = [
		CURSOR_VERSION,
		state.binding,
		state.limit,
		state.offset,
		state.prefix,
	]
	return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
}

export function decodeCursor(
	cursor: string,
	binding: string,
	maxLimit: number,
): ContinuationState {
	let payload: unknown
	try {
		const base64 = cursor.replaceAll("-", "+").replaceAll("_", "/")
		payload = JSON.parse(atob(base64))
	} catch {
		throw new Error(STALE_CURSOR)
	}
	if (!Array.isArray(payload) || payload.length !== 5)
		throw new Error(STALE_CURSOR)
	const [version, boundTo, limit, offset, prefix] = payload
	const valid =
		version === CURSOR_VERSION &&
		boundTo === binding &&
		Number.isInteger(limit) &&
		limit >= 1 &&
		limit <= maxLimit &&
		Number.isInteger(offset) &&
		offset >= 1 &&
		offset < RANKED_TOP_K &&
		typeof prefix === "string" &&
		PREFIX.test(prefix)
	if (!valid) throw new Error(STALE_CURSOR)
	return { binding, limit, offset, prefix }
}
