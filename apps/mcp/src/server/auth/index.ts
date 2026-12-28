import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose"
import { sessionInfoSchema, type SessionInfo } from "../../shared/types"

const FETCH_TIMEOUT_MS = 30_000

export interface AuthUser {
	userId: string
	organizationId: string
	bearerToken: string
	oauthClientId?: string
	scopes: string[]
	expiresAt?: number
}

const remoteJwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

function authIssuer(apiUrl: string): string {
	return `${apiUrl.replace(/\/+$/, "")}/api/auth`
}

function getRemoteJwks(jwksUrl: string) {
	let keySet = remoteJwks.get(jwksUrl)
	if (!keySet) {
		keySet = createRemoteJWKSet(new URL(jwksUrl))
		remoteJwks.set(jwksUrl, keySet)
	}
	return keySet
}

export async function fetchSession(
	bearerToken: string,
	apiUrl: string,
): Promise<SessionInfo> {
	const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/session`, {
		method: "GET",
		headers: { Authorization: `Bearer ${bearerToken}` },
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
	})

	if (response.status === 429) {
		await discardBody(response)
		throw new SessionRateLimited(response.headers.get("Retry-After"))
	}
	if (!response.ok) {
		throw Object.assign(
			new Error(`Session request failed with status ${response.status}`),
			{ status: response.status },
		)
	}

	const result = sessionInfoSchema.safeParse(await response.json())
	if (!result.success) {
		throw new Error("Invalid session response")
	}

	return result.data
}

// Opaque Supermemory API keys (sm_...) authenticate via the session endpoint
// instead of JWT verification. Successful lookups are cached per isolate so a
// busy MCP session doesn't re-validate on every JSON-RPC message.
const API_KEY_PATTERN = /^sm_\S{17,}$/
const API_KEY_CACHE_TTL_MS = 60_000
const API_KEY_CACHE_MAX_ENTRIES = 1000

const apiKeyCache = new Map<string, { user: AuthUser; expiresAt: number }>()

export class SessionRateLimited extends Error {
	constructor(readonly retryAfter: string | null) {
		super("Session rate limit exceeded")
	}
}

export function isApiKey(token: string): boolean {
	return API_KEY_PATTERN.test(token)
}

// Upstream was unreachable, not the token being bad: reporting these as invalid_token makes clients discard working credentials.
export class TransientAuthError extends Error {
	readonly status?: number

	constructor(message: string, status?: number) {
		super(message)
		this.name = "TransientAuthError"
		this.status = status
	}
}

const TRANSIENT_ERROR_NAMES = new Set([
	"AbortError",
	"TimeoutError",
	"JWKSTimeout",
])

// ERR_JOSE_GENERIC is what jose throws when the JWKS endpoint answers non-200 or unparseable JSON.
const TRANSIENT_JOSE_CODES = new Set(["ERR_JWKS_TIMEOUT", "ERR_JOSE_GENERIC"])

function transientAuthErrorFor(error: unknown): TransientAuthError | null {
	const status = (error as { status?: unknown } | null)?.status
	if (typeof status === "number" && status !== 401 && status !== 403) {
		return new TransientAuthError(`Session endpoint returned ${status}`, status)
	}
	if (error instanceof TypeError) {
		return new TransientAuthError(`Auth backend unreachable: ${error.message}`)
	}
	if (error instanceof Error && TRANSIENT_ERROR_NAMES.has(error.name)) {
		return new TransientAuthError(error.message)
	}
	const code = (error as { code?: unknown } | null)?.code
	if (typeof code === "string" && TRANSIENT_JOSE_CODES.has(code)) {
		return new TransientAuthError(
			`JWKS fetch failed: ${(error as Error).message}`,
		)
	}
	return null
}

export async function validateApiKey(
	token: string,
	apiUrl: string,
): Promise<AuthUser | null> {
	if (!isApiKey(token)) return null

	const cached = apiKeyCache.get(token)
	if (cached && cached.expiresAt > Date.now()) return cached.user

	try {
		const session = await fetchSession(token, apiUrl)
		const organizationId = session.org?.id
		if (!organizationId) return null

		const user: AuthUser = {
			userId: session.user.id,
			organizationId,
			bearerToken: token,
			scopes: [],
		}
		if (apiKeyCache.size >= API_KEY_CACHE_MAX_ENTRIES) apiKeyCache.clear()
		apiKeyCache.set(token, {
			user,
			expiresAt: Date.now() + API_KEY_CACHE_TTL_MS,
		})
		return user
	} catch (error) {
		if (error instanceof SessionRateLimited) throw error
		const transient = transientAuthErrorFor(error)
		if (transient) {
			console.error(
				`Auth backend unavailable during API key validation: ${transient.message}`,
				error,
			)
			throw transient
		}
		console.warn(
			`API key rejected: ${error instanceof Error ? error.message : String(error)}`,
		)
		return null
	}
}

const GRANT_CACHE_TTL_MS = 60_000
const GRANT_STALE_LIMIT_MS = 5 * 60_000
const GRANT_CHECK_TIMEOUT_MS = 3_000
const GRANT_CHECK_RETRY_MS = 15_000
const GRANT_CHECK_ABANDONED_MS = GRANT_CHECK_TIMEOUT_MS + 1_000
const GRANT_CHECK_POLL_MS = 20
const GRANT_CACHE_MAX_ENTRIES = 1000
const REFUSAL_CODES = new Set(["grant_revoked", "not_org_member"])

type GrantAnswer =
	| { active: false }
	| { active: true; verifiedAt: number; recheckAt: number }
type GrantCheck = {
	askedAt: number
	refused?: boolean
	unanswered?: boolean
	limited?: SessionRateLimited
}
type GrantReply = {
	answer: boolean | null | SessionRateLimited
	bodyRead?: Promise<void>
}

const grantCache = new Map<string, GrantAnswer>()
const grantChecks = new Map<string, GrantCheck>()

async function tokenDigest(token: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	)
	return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

// Cancelling an unread answer resets the connection and the API logs an error, so the rest is read and thrown away.
async function discardBody(response: Response) {
	await response.body?.pipeTo(new WritableStream()).catch(() => undefined)
}

// The API also sends a bare 401 when its own auth lookup fails, so only a coded refusal (grant revoked, user left the org) refuses; a null answer means unknown.
async function askGrantState(
	token: string,
	apiUrl: string,
): Promise<GrantReply> {
	try {
		let bodyRead: Promise<void> | undefined
		const response = await fetch(`${apiUrl.replace(/\/+$/, "")}/session`, {
			method: "GET",
			headers: { Authorization: `Bearer ${token}` },
			redirect: "manual",
			signal: AbortSignal.timeout(GRANT_CHECK_TIMEOUT_MS),
		})
		if (response.status === 401) {
			const body: unknown = await response.json().catch(() => null)
			const code = (body as { code?: unknown } | null)?.code
			if (typeof code === "string" && REFUSAL_CODES.has(code))
				return { answer: false }
		} else {
			bodyRead = discardBody(response)
			if (response.status === 429) {
				return {
					answer: new SessionRateLimited(response.headers.get("Retry-After")),
					bodyRead,
				}
			}
			if (response.ok) return { answer: true, bodyRead }
		}
		console.warn(
			`Grant check unanswered: session endpoint returned ${response.status}`,
		)
		return { answer: null, bodyRead }
	} catch (error) {
		console.warn(
			`Grant check unanswered: ${error instanceof Error ? error.message : String(error)}`,
		)
		return { answer: null }
	}
}

function rememberGrant(key: string, answer: GrantAnswer) {
	grantCache.delete(key)
	const oldest = grantCache.keys().next()
	if (grantCache.size >= GRANT_CACHE_MAX_ENTRIES && !oldest.done) {
		grantCache.delete(oldest.value)
	}
	grantCache.set(key, answer)
}

// Retry-After in seconds, never sooner than an ordinary failed check would retry.
function retryDelayMs(retryAfter: string | null): number {
	const seconds = Number(retryAfter)
	return Number.isFinite(seconds) && seconds > 0
		? Math.max(GRANT_CHECK_RETRY_MS, seconds * 1000)
		: GRANT_CHECK_RETRY_MS
}

// A refusal is final for its token, and an unanswered check can only keep a recent confirmation, never create one.
function settleGrantCheck(
	key: string,
	cached: GrantAnswer | undefined,
	check: GrantCheck,
	answer: GrantReply["answer"],
): boolean {
	const known = grantCache.get(key) ?? cached
	let entry = known
	if (answer === false || check.refused) {
		entry = { active: false }
	} else if (answer instanceof SessionRateLimited) {
		// Like any unanswered check, a 429 keeps a recent confirmation; only a token without one is throttled.
		const now = Date.now()
		if (!known?.active || now >= known.verifiedAt + GRANT_STALE_LIMIT_MS) {
			check.limited = answer
			throw answer
		}
		const retryAt = now + retryDelayMs(answer.retryAfter)
		entry = { ...known, recheckAt: Math.max(known.recheckAt, retryAt) }
	} else if (answer) {
		const recheckAt = check.askedAt + GRANT_CACHE_TTL_MS
		entry = { active: true, verifiedAt: check.askedAt, recheckAt }
	} else if (known?.active) {
		const retryAt = Date.now() + GRANT_CHECK_RETRY_MS
		entry = { ...known, recheckAt: Math.max(known.recheckAt, retryAt) }
	}

	const stale =
		entry?.active && Date.now() >= entry.verifiedAt + GRANT_STALE_LIMIT_MS
	if (!entry || stale) {
		check.unanswered = true
		throw new TransientAuthError("Grant check unanswered")
	}
	rememberGrant(key, entry)
	return entry.active
}

// A live check is never evicted, so two requests cannot both lead one token's check before it is abandoned.
function claimGrantCheck(key: string): GrantCheck {
	const check: GrantCheck = { askedAt: Date.now() }
	grantChecks.delete(key)
	for (const [other, { askedAt }] of grantChecks) {
		if (check.askedAt < askedAt + GRANT_CHECK_ABANDONED_MS) break
		grantChecks.delete(other)
	}
	if (grantChecks.size >= GRANT_CACHE_MAX_ENTRIES) {
		throw new TransientAuthError("Too many grant checks in flight")
	}
	grantChecks.set(key, check)
	return check
}

// Requests for one token share a check by polling for its result in the cache; awaiting another request's promise can hang a Worker.
async function isGrantActive(token: string, apiUrl: string): Promise<boolean> {
	const key = await tokenDigest(token)
	const giveUpAt = Date.now() + 2 * GRANT_CHECK_ABANDONED_MS
	let joined: GrantCheck | undefined
	for (;;) {
		const now = Date.now()
		const cached = grantCache.get(key)
		if (cached && !cached.active) return false
		if (joined?.limited) throw joined.limited
		if (
			cached &&
			now < cached.recheckAt &&
			now < cached.verifiedAt + GRANT_STALE_LIMIT_MS
		) {
			return true
		}
		if (joined?.unanswered || now >= giveUpAt) {
			throw new TransientAuthError("Grant check unanswered")
		}

		joined = grantChecks.get(key)
		if (joined && now < joined.askedAt + GRANT_CHECK_ABANDONED_MS) {
			await new Promise((resolve) => setTimeout(resolve, GRANT_CHECK_POLL_MS))
			continue
		}

		const check = claimGrantCheck(key)
		const { answer, bodyRead } = await askGrantState(token, apiUrl)
		try {
			const current = grantChecks.get(key)
			if (current === check) {
				grantChecks.delete(key)
				return settleGrantCheck(key, cached, check, answer)
			}
			if (answer === false) {
				if (current) current.refused = true
				rememberGrant(key, { active: false })
				return false
			}
			joined = undefined
		} finally {
			await bodyRead
		}
	}
}

export async function validateOAuthToken(
	token: string,
	apiUrl: string,
	audience: string,
	keySet?: JWTVerifyGetKey,
): Promise<AuthUser | null> {
	const user = await verifyOAuthClaims(token, apiUrl, audience, keySet)
	if (!user) return null
	if (await isGrantActive(token, apiUrl)) return user

	console.warn("OAuth token rejected: grant is no longer active")
	return null
}

async function verifyOAuthClaims(
	token: string,
	apiUrl: string,
	audience: string,
	keySet?: JWTVerifyGetKey,
): Promise<AuthUser | null> {
	try {
		const issuer = authIssuer(apiUrl)
		const verifier = keySet ?? getRemoteJwks(`${issuer}/jwks`)
		const { payload } = await jwtVerify(token, verifier, {
			issuer,
			audience,
		})
		if (typeof payload.sub !== "string" || payload.sub.length === 0) {
			return null
		}
		if (
			typeof payload.organization_id !== "string" ||
			payload.organization_id.length === 0
		) {
			return null
		}

		const rawScopes = payload.scope ?? payload.scopes
		const scopes = Array.isArray(rawScopes)
			? rawScopes.filter((scope): scope is string => typeof scope === "string")
			: typeof rawScopes === "string"
				? rawScopes.split(/\s+/).filter(Boolean)
				: []

		return {
			userId: payload.sub,
			organizationId: payload.organization_id,
			bearerToken: token,
			oauthClientId:
				typeof payload.azp === "string"
					? payload.azp
					: typeof payload.client_id === "string"
						? payload.client_id
						: undefined,
			scopes,
			expiresAt: payload.exp,
		}
	} catch (error) {
		const transient = transientAuthErrorFor(error)
		if (transient) {
			console.error(
				`Auth backend unavailable during OAuth token validation: ${transient.message}`,
				error,
			)
			throw transient
		}
		console.warn(
			`OAuth token rejected: ${error instanceof Error ? error.message : String(error)}`,
		)
		return null
	}
}
