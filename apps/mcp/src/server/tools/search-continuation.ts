const CURSOR_VERSION = 1
export const DONE_OFFSET = -1

export const STALE_CURSOR =
	"This cursor belongs to a different search. Pass the same query, namespace or namespaces, filter and documentId as the search that returned it, or search again without cursor."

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

// Fingerprints the passages already shown, so a continuation can tell when re-ranking moved them.
export function rankPrefix(ids: string[]): Promise<string> {
	return digest(ids, 8)
}

export function isDone(offset: number): boolean {
	return offset === DONE_OFFSET
}

export function encodeCursor(state: ContinuationState): string | null {
	if (state.offsets.every(isDone)) return null
	const payload = [
		CURSOR_VERSION,
		state.binding,
		state.limit,
		state.offsets,
		state.prefixes,
	]
	return toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
}

export function decodeCursor(
	cursor: string,
	binding: string,
): ContinuationState {
	let payload: unknown
	try {
		const base64 = cursor.replaceAll("-", "+").replaceAll("_", "/")
		payload = JSON.parse(atob(base64))
	} catch {
		throw new Error(STALE_CURSOR)
	}
	if (!Array.isArray(payload)) throw new Error(STALE_CURSOR)
	const [version, boundTo, limit, offsets, prefixes] = payload
	const valid =
		version === CURSOR_VERSION &&
		boundTo === binding &&
		Number.isInteger(limit) &&
		Array.isArray(offsets) &&
		offsets.every(
			(offset) => Number.isInteger(offset) && offset >= DONE_OFFSET,
		) &&
		Array.isArray(prefixes) &&
		prefixes.length === offsets.length &&
		prefixes.every((prefix) => typeof prefix === "string")
	if (!valid) throw new Error(STALE_CURSOR)
	return { binding, limit, offsets, prefixes }
}
