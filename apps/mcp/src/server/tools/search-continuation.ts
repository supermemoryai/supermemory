import { RANKED_TOP_K } from "../client"

const CURSOR_VERSION = 1
const PREFIX = /^[A-Za-z0-9_-]{11}$/
export const DONE_OFFSET = -1
export const FAILED_OFFSET = -2

export const STALE_CURSOR =
	"This cursor belongs to a different search. Pass the same query, searchMode, namespace or namespaces and filter as the search that returned it, or search again without cursor."

export interface ContinuationState {
	limit: number
	offsets: number[]
	prefixes: string[]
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

export function isDone(offset: number): boolean {
	return offset === DONE_OFFSET || offset === FAILED_OFFSET
}

// One-space cursors keep the scalar offset and prefix that cursors from before namespaces carry.
export function encodeCursor(
	state: ContinuationState,
	grouped: boolean,
): string | null {
	if (state.offsets.every(isDone)) return null
	if (!grouped && state.offsets[0] === 0) return null
	const payload = [
		CURSOR_VERSION,
		state.binding,
		state.limit,
		grouped ? state.offsets : state.offsets[0],
		grouped ? state.prefixes : state.prefixes[0],
	]
	return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
}

export function decodeCursor(
	cursor: string,
	binding: string,
	maxLimit: number,
	grouped: boolean,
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
	const [version, boundTo, limit, offsetField, prefixField] = payload
	const offsets = grouped ? offsetField : [offsetField]
	const prefixes = grouped ? prefixField : [prefixField]
	const valid =
		version === CURSOR_VERSION &&
		boundTo === binding &&
		Number.isInteger(limit) &&
		limit >= 1 &&
		limit <= maxLimit &&
		Array.isArray(offsets) &&
		Array.isArray(prefixes) &&
		prefixes.length === offsets.length &&
		offsets.some((offset) => !isDone(offset)) &&
		offsets.every((offset, index) =>
			isDone(offset)
				? prefixes[index] === ""
				: Number.isInteger(offset) &&
					offset >= (grouped ? 0 : 1) &&
					offset < RANKED_TOP_K &&
					typeof prefixes[index] === "string" &&
					PREFIX.test(prefixes[index]),
		)
	if (!valid) throw new Error(STALE_CURSOR)
	return { binding, limit, offsets, prefixes }
}
