import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import {
	fetchSession,
	SessionRateLimited,
	TransientAuthError,
	validateApiKey,
	validateOAuthToken,
} from "./index"

const API_URL = "https://api.example.com"
const ISSUER = `${API_URL}/api/auth`
const MCP_RESOURCE = "https://mcp.example.com/mcp"

describe("MCP authentication", () => {
	let privateKey: CryptoKey
	let keySet: ReturnType<typeof createLocalJWKSet>

	beforeAll(async () => {
		const keys = await generateKeyPair("RS256")
		privateKey = keys.privateKey
		const publicJwk = await exportJWK(keys.publicKey)
		publicJwk.kid = "test-key"
		keySet = createLocalJWKSet({ keys: [publicJwk] })
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.unstubAllGlobals()
	})

	async function signToken(
		overrides: {
			audience?: string
			subject?: string
			expiresIn?: string
			organizationId?: string
		} = {},
	) {
		let token = new SignJWT({
			...(overrides.organizationId === ""
				? {}
				: { organization_id: overrides.organizationId ?? "org_test" }),
			azp: "client_test",
			scope: "openid profile",
			jti: crypto.randomUUID(),
		})
			.setProtectedHeader({ alg: "RS256", kid: "test-key" })
			.setIssuer(ISSUER)
			.setAudience(overrides.audience ?? MCP_RESOURCE)
			.setIssuedAt()
			.setExpirationTime(overrides.expiresIn ?? "5m")

		if (overrides.subject !== "") {
			token = token.setSubject(overrides.subject ?? "user_test")
		}

		return token.sign(privateKey)
	}

	function revokedGrantResponse() {
		return Response.json(
			{ error: "Unauthorized", code: "grant_revoked" },
			{ status: 401 },
		)
	}

	function grantCheck(...answers: Array<number | "revoked">) {
		const fetchSpy = vi.fn()
		for (const answer of answers) {
			fetchSpy.mockResolvedValueOnce(
				answer === "revoked"
					? revokedGrantResponse()
					: new Response(null, { status: answer }),
			)
		}
		vi.stubGlobal("fetch", fetchSpy)
		return fetchSpy
	}

	function trackedBody(chunks: string[], breakAfter = chunks.length) {
		const state = { chunksRead: 0, finished: false, cancelled: false }
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (state.chunksRead >= breakAfter && breakAfter < chunks.length) {
					controller.error(new Error("connection reset"))
					return
				}
				const chunk = chunks[state.chunksRead]
				if (chunk === undefined) {
					state.finished = true
					controller.close()
					return
				}
				state.chunksRead++
				controller.enqueue(new TextEncoder().encode(chunk))
			},
			cancel() {
				state.cancelled = true
			},
		})
		return { body, state }
	}

	function slowBody(onEnd: () => void) {
		const state = { finished: false }
		const body = new ReadableStream<Uint8Array>(
			{
				pull(controller) {
					return new Promise<void>((resolve) => {
						setTimeout(() => {
							onEnd()
							state.finished = true
							controller.close()
							resolve()
						}, 10)
					})
				},
			},
			{ highWaterMark: 0 },
		)
		return { body, state }
	}

	function startClock() {
		const origin = Date.now()
		const clock = vi.spyOn(Date, "now").mockReturnValue(origin)
		return (ms: number) => clock.mockReturnValue(origin + ms)
	}

	function controlPolling() {
		const parked: Array<() => void> = []
		const realSetTimeout = globalThis.setTimeout
		let held = true
		vi.spyOn(globalThis, "setTimeout").mockImplementation(((
			callback: () => void,
			ms?: number,
		) => {
			if (held && ms === 20) {
				parked.push(callback)
				return 0
			}
			return realSetTimeout(callback, ms)
		}) as typeof setTimeout)
		const tick = () => {
			for (const callback of parked.splice(0)) callback()
		}
		return {
			waiting: () => parked.length,
			tick,
			tickFirst: () => parked.shift()?.(),
			release: () => {
				held = false
				tick()
			},
		}
	}

	function pendingGrantChecks(count: number) {
		const checks = Array.from({ length: count }, () =>
			Promise.withResolvers<Response>(),
		)
		const fetchSpy = vi.fn()
		for (const check of checks) fetchSpy.mockReturnValueOnce(check.promise)
		vi.stubGlobal("fetch", fetchSpy)
		return { checks, fetchSpy }
	}

	it("admits an MCP-audience OAuth token whose grant the API confirms", async () => {
		const fetchSpy = grantCheck(200)
		const token = await signToken()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toEqual({
			userId: "user_test",
			organizationId: "org_test",
			bearerToken: token,
			oauthClientId: "client_test",
			scopes: ["openid", "profile"],
			expiresAt: expect.any(Number),
		})
		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(fetchSpy).toHaveBeenCalledWith(
			`${API_URL}/session`,
			expect.objectContaining({
				headers: { Authorization: `Bearer ${token}` },
			}),
		)
	})

	it("asks the API about a grant once per minute, not on every request", async () => {
		const fetchSpy = grantCheck(200, 200)
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(59_999)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		at(60_000)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("counts the minute from when the API was asked, not from when it answered", async () => {
		const { checks, fetchSpy } = pendingGrantChecks(1)
		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 200 }))
		const token = await signToken()
		const at = startClock()

		const first = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		at(2_000)
		checks[0]?.resolve(new Response(null, { status: 200 }))
		await first

		at(60_000)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("refuses a correctly signed token whose grant the API reports revoked", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		grantCheck("revoked")
		const token = await signToken()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(warn).toHaveBeenCalledWith(
			"OAuth token rejected: grant is no longer active",
		)
	})

	it("refuses a token whose user the API reports is no longer in the token's org", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValueOnce(
					Response.json(
						{ error: "Unauthorized", code: "not_org_member" },
						{ status: 401 },
					),
				),
		)
		const token = await signToken()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(warn).toHaveBeenCalledWith(
			"OAuth token rejected: grant is no longer active",
		)
	})

	it("refuses an admitted token within a minute of its grant being revoked", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck(200, "revoked")
		const token = await signToken()
		const at = startClock()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()

		at(59_999)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		at(60_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("keeps refusing a revoked grant without asking the API on every request", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck("revoked")
		const token = await signToken()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	})

	it("reads an active grant's answer to the end instead of dropping the connection", async () => {
		const { body, state } = trackedBody(['{"user":{"id":', '"user_test"}}'])
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(new Response(body, { status: 200 })),
		)

		await expect(
			validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
		).resolves.toMatchObject({ userId: "user_test" })
		expect(state).toEqual({ chunksRead: 2, finished: true, cancelled: false })
	})

	it.each([
		503, 403, 302,
	])("reads an unanswered check's %i answer to the end before giving up", async (status) => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const { body, state } = trackedBody(["<html>", "upstream error", "</html>"])
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(new Response(body, { status })),
		)

		await expect(
			validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
		expect(state).toEqual({ chunksRead: 3, finished: true, cancelled: false })
	})

	it("still admits on a 2xx whose body breaks off after the status", async () => {
		const { body, state } = trackedBody(['{"user":{"id":', '"user_test"}}'], 1)
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValueOnce(new Response(body, { status: 200 })),
		)

		await expect(
			validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
		).resolves.toMatchObject({ userId: "user_test" })
		expect(state).toMatchObject({ chunksRead: 1, finished: false })
	})

	it("settles an unanswered check when its status arrives, not when a slow body ends", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const advance = startClock()
		const token = await signToken()
		const slow = slowBody(() => advance(300_100))
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(new Response(slow.body, { status: 503 }))
		vi.stubGlobal("fetch", fetchSpy)
		const admit = () => validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)

		await expect(admit()).resolves.toMatchObject({ userId: "user_test" })
		advance(299_900)
		await expect(admit()).resolves.toMatchObject({ userId: "user_test" })
		expect(fetchSpy).toHaveBeenCalledTimes(2)
		expect(slow.state.finished).toBe(true)
	})

	it("starts the retry wait when an unanswered check's status arrives, not when its body ends", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const advance = startClock()
		const token = await signToken()
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(
				new Response(slowBody(() => advance(110_000)).body, { status: 503 }),
			)
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
		vi.stubGlobal("fetch", fetchSpy)
		const admit = () => validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)

		await admit()
		advance(100_000)
		await admit()
		advance(114_999)
		await admit()
		expect(fetchSpy).toHaveBeenCalledTimes(2)
		advance(115_000)
		await admit()
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	it("answers a never-verified token with a transient error, not admission, when the check goes unanswered", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(new Response(null, { status: 403 }))
			.mockResolvedValueOnce(
				new Response(null, { status: 302, headers: { Location: "/login" } }),
			)
			.mockRejectedValueOnce(
				Object.assign(new Error("The operation was aborted"), {
					name: "TimeoutError",
				}),
			)
			.mockRejectedValueOnce(new TypeError("fetch failed"))
		vi.stubGlobal("fetch", fetchSpy)

		for (let check = 0; check < 5; check++) {
			await expect(
				validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
			).rejects.toThrow(TransientAuthError)
		}
		expect(warn.mock.calls.map(([message]) => message)).toEqual([
			"Grant check unanswered: session endpoint returned 503",
			"Grant check unanswered: session endpoint returned 403",
			"Grant check unanswered: session endpoint returned 302",
			"Grant check unanswered: The operation was aborted",
			"Grant check unanswered: fetch failed",
		])
		expect(fetchSpy).toHaveBeenCalledWith(
			`${API_URL}/session`,
			expect.objectContaining({ redirect: "manual" }),
		)
	})

	it("treats a 401 without the revoked-grant code as unknown, never as revoked", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 401 }))
			.mockResolvedValueOnce(
				Response.json({ error: "Unauthorized" }, { status: 401 }),
			)
			.mockResolvedValueOnce(
				Response.json(
					{ error: "Unauthorized", code: "user_banned" },
					{ status: 401 },
				),
			)
			.mockResolvedValueOnce(new Response("grant_revoked", { status: 401 }))
			.mockResolvedValueOnce(
				Response.json({ code: "grant_revoked" }, { status: 403 }),
			)
		vi.stubGlobal("fetch", fetchSpy)

		for (let check = 0; check < 5; check++) {
			await expect(
				validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
			).rejects.toThrow(TransientAuthError)
		}
		expect(fetchSpy).toHaveBeenCalledTimes(5)
	})

	it("asks again on the next request after a never-verified token's check went unanswered", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck(503, 200)
		const token = await signToken()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toMatchObject({ userId: "user_test" })
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("keeps a recently confirmed grant admitted through a failed check and retries after 15 seconds", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck(200, 401, "revoked")
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(60_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()

		at(74_999)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		at(75_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	function rateLimited(retryAfter?: string) {
		return new Response(null, {
			status: 429,
			headers: retryAfter ? { "Retry-After": retryAfter } : {},
		})
	}

	it("keeps a recently confirmed grant admitted through a rate-limited check and waits for Retry-After", async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(rateLimited("30"))
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
		vi.stubGlobal("fetch", fetchSpy)
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(60_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()

		at(89_999)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		at(90_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	it("waits at least 15 seconds after a rate-limited check with a short or missing Retry-After", async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(rateLimited("1"))
			.mockResolvedValueOnce(rateLimited())
		vi.stubGlobal("fetch", fetchSpy)
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(60_000)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(74_999)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		at(75_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
		at(89_999)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	it("passes a rate limit on to a token without a recent confirmation", async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(rateLimited("24"))
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockResolvedValueOnce(rateLimited("24"))
		vi.stubGlobal("fetch", fetchSpy)
		const token = await signToken()
		const at = startClock()

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).rejects.toMatchObject({
			constructor: SessionRateLimited,
			retryAfter: "24",
		})

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		at(300_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).rejects.toBeInstanceOf(SessionRateLimited)
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	it("stops admitting five minutes after the last successful check, however often checks fail", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 200 }))
			.mockImplementation(async () => new Response(null, { status: 503 }))
		vi.stubGlobal("fetch", fetchSpy)
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		for (const ms of [60_000, 120_000, 180_000, 240_000, 299_999]) {
			at(ms)
			await expect(
				validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
			).resolves.not.toBeNull()
		}
		expect(fetchSpy).toHaveBeenCalledTimes(6)

		at(300_000)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
		expect(fetchSpy).toHaveBeenCalledTimes(7)

		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 200 }))
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.not.toBeNull()
	})

	it("keeps a revoked grant refused for good, without asking the API again", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = vi
			.fn()
			.mockResolvedValueOnce(revokedGrantResponse())
			.mockImplementation(async () => new Response(null, { status: 200 }))
		vi.stubGlobal("fetch", fetchSpy)
		const token = await signToken()
		const at = startClock()

		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		for (const ms of [60_000, 300_000, 3_000_000]) {
			at(ms)
			await expect(
				validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
			).resolves.toBeNull()
		}
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	})

	it("stays safe when the cache evicts an entry: a confirmation mid-recheck survives, a refusal is asked again", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const revoked = await signToken()
		const confirmed = await signToken()
		const at = startClock()
		grantCheck("revoked", 200)
		await validateOAuthToken(revoked, API_URL, MCP_RESOURCE, keySet)
		await validateOAuthToken(confirmed, API_URL, MCP_RESOURCE, keySet)

		at(60_000)
		const { checks, fetchSpy } = pendingGrantChecks(1)
		const recheck = validateOAuthToken(confirmed, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

		fetchSpy.mockImplementation(async () => new Response(null, { status: 200 }))
		for (let other = 0; other < 1000; other++) {
			await validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet)
		}

		checks[0]?.resolve(new Response(null, { status: 503 }))
		await expect(recheck).resolves.not.toBeNull()

		fetchSpy.mockResolvedValueOnce(new Response(null, { status: 503 }))
		await expect(
			validateOAuthToken(revoked, API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
	})

	it.each([
		["active", 200, "admit"],
		["revoked", "revoked", "refuse"],
		["unanswered", 503, "fail"],
	] as const)("shares one API check between concurrent requests when it comes back %s", async (_name, answer, outcome) => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(1)
		const token = await signToken()

		const requests = [1, 2, 3].map(() =>
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet).then(
				(user) => (user ? "admit" : "refuse"),
				(error) => (error instanceof TransientAuthError ? "fail" : "throw"),
			),
		)
		await vi.waitFor(() => expect(polling.waiting()).toBe(2))
		expect(fetchSpy).toHaveBeenCalledTimes(1)
		checks[0]?.resolve(
			answer === "revoked"
				? revokedGrantResponse()
				: new Response(null, { status: answer }),
		)
		polling.release()

		await expect(Promise.all(requests)).resolves.toEqual([
			outcome,
			outcome,
			outcome,
		])
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	})

	it("lets exactly one waiting request take over a check whose request died", async () => {
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(2)
		const token = await signToken()
		const at = startClock()

		void validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		const waiters = [1, 2].map(() =>
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		)
		await vi.waitFor(() => expect(polling.waiting()).toBe(2))

		at(3_999)
		polling.tick()
		await vi.waitFor(() => expect(polling.waiting()).toBe(2))
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		at(4_000)
		polling.tick()
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))
		checks[1]?.resolve(new Response(null, { status: 200 }))
		polling.release()

		for (const waiter of waiters) {
			await expect(waiter).resolves.toMatchObject({ userId: "user_test" })
		}
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it.each([
		["the original check refuses first", 0, "revoked", ["refuse", "refuse"]],
		["the takeover refuses first", 1, "revoked", ["refuse", "refuse"]],
		["the original check confirms first", 0, 200, ["refuse", "refuse"]],
		["the takeover confirms first", 1, 200, ["refuse", "admit"]],
	] as const)("never lets an active answer undo a refusal when %s", async (_name, firstToSettle, firstAnswer, outcomes) => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(2)
		const token = await signToken()
		const at = startClock()
		const done = [false, false]
		const outcome = (index: number, request: Promise<unknown>) =>
			request.then((user) => {
				done[index] = true
				return user ? "admit" : "refuse"
			})
		const settle = (index: number, answer: 200 | "revoked") =>
			checks[index]?.resolve(
				answer === 200
					? new Response(null, { status: 200 })
					: revokedGrantResponse(),
			)

		const original = outcome(
			0,
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		const takeover = outcome(
			1,
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))
		at(4_000)
		polling.tickFirst()
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))

		settle(firstToSettle, firstAnswer)
		await vi.waitFor(() =>
			expect(done[firstToSettle] || polling.waiting() === 1).toBe(true),
		)
		settle(1 - firstToSettle, firstAnswer === 200 ? "revoked" : 200)
		polling.release()
		await expect(Promise.all([original, takeover])).resolves.toEqual(outcomes)

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(2)
	})

	it("does not admit a waiting request on a shared answer that is five minutes old", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(1)
		const token = await signToken()
		const at = startClock()

		const leader = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		const waiter = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))

		checks[0]?.resolve(new Response(null, { status: 200 }))
		await expect(leader).resolves.not.toBeNull()
		at(300_000)
		polling.release()

		await expect(waiter).rejects.toThrow(TransientAuthError)
	})

	it("keeps a displaced check's refusal even if the cache evicts it before the takeover answers active", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(2)
		const token = await signToken()
		const at = startClock()

		const original = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		const takeover = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))
		at(4_000)
		polling.tickFirst()
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))

		checks[0]?.resolve(revokedGrantResponse())
		await expect(original).resolves.toBeNull()
		fetchSpy.mockImplementation(async () => new Response(null, { status: 200 }))
		for (let other = 0; other < 1000; other++) {
			await validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet)
		}

		checks[1]?.resolve(new Response(null, { status: 200 }))
		await expect(takeover).resolves.toBeNull()
	})

	it("asks the API again, and admits nobody, when a takeover's refusal is evicted before displaced and waiting requests resume", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const polling = controlPolling()
		const { checks, fetchSpy } = pendingGrantChecks(2)
		const token = await signToken()
		const at = startClock()

		const original = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
		const takeover = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))
		const waiter = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(2))

		at(4_000)
		polling.tickFirst()
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
		checks[0]?.resolve(new Response(null, { status: 200 }))
		await vi.waitFor(() => expect(polling.waiting()).toBe(2))
		checks[1]?.resolve(revokedGrantResponse())
		await expect(takeover).resolves.toBeNull()

		fetchSpy.mockImplementation(async () => new Response(null, { status: 200 }))
		for (let other = 0; other < 1000; other++) {
			await validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet)
		}
		const asked = fetchSpy.mock.calls.length
		fetchSpy.mockImplementation(async () => revokedGrantResponse())
		polling.release()

		await expect(original).resolves.toBeNull()
		await expect(waiter).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(asked + 1)
	})

	it("does not fall back to an old confirmation after a takeover's refusal was evicted", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck(200)
		const token = await signToken()
		const at = startClock()
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)

		at(60_000)
		const polling = controlPolling()
		const stuck = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(stuck.promise)
		const original = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
		const takeover = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))

		at(64_000)
		fetchSpy.mockResolvedValueOnce(revokedGrantResponse())
		polling.release()
		await expect(takeover).resolves.toBeNull()

		fetchSpy.mockImplementation(async () => new Response(null, { status: 200 }))
		for (let other = 0; other < 1000; other++) {
			await validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet)
		}
		fetchSpy.mockImplementation(async () => new Response(null, { status: 503 }))
		stuck.resolve(new Response(null, { status: 503 }))

		await expect(original).rejects.toThrow(TransientAuthError)
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
	})

	it("does not let a waiting request push back the retry after a failed check", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = grantCheck(200)
		const token = await signToken()
		const at = startClock()
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)

		at(60_000)
		const polling = controlPolling()
		const failing = Promise.withResolvers<Response>()
		fetchSpy.mockReturnValueOnce(failing.promise)
		const leader = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
		const waiter = validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		await vi.waitFor(() => expect(polling.waiting()).toBe(1))

		failing.resolve(new Response(null, { status: 503 }))
		await expect(leader).resolves.not.toBeNull()
		at(67_000)
		polling.release()
		await expect(waiter).resolves.not.toBeNull()

		at(74_999)
		await validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet)
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		at(75_000)
		fetchSpy.mockResolvedValueOnce(revokedGrantResponse())
		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	})

	it("answers with a transient error rather than dropping a live check when 1,000 are in flight", async () => {
		startClock()
		const pending: Array<PromiseWithResolvers<Response>> = []
		const fetchSpy = vi.fn(() => {
			const check = Promise.withResolvers<Response>()
			pending.push(check)
			return check.promise
		})
		vi.stubGlobal("fetch", fetchSpy)

		const requests: Array<Promise<unknown>> = []
		for (let request = 0; request < 1000; request++) {
			requests.push(
				validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
			)
		}
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1000))

		await expect(
			validateOAuthToken(await signToken(), API_URL, MCP_RESOURCE, keySet),
		).rejects.toThrow(TransientAuthError)
		expect(fetchSpy).toHaveBeenCalledTimes(1000)

		for (const check of pending) {
			check.resolve(new Response(null, { status: 200 }))
		}
		await expect(Promise.all(requests)).resolves.toHaveLength(1000)
	})

	it("rejects a token without an organization boundary", async () => {
		const token = await signToken({ organizationId: "" })

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
	})

	it("rejects a token issued for a different audience", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		const token = await signToken({ audience: "https://api.example.com" })

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(warn).toHaveBeenCalledTimes(1)
		expect(warn.mock.calls[0]?.[0]).toMatch(/^OAuth token rejected: /)
		expect(error).not.toHaveBeenCalled()
	})

	it("rejects expired tokens and tokens without a subject", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		const expired = await signToken({ expiresIn: "-1s" })
		const noSubject = await signToken({ subject: "" })

		await expect(
			validateOAuthToken(expired, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		await expect(
			validateOAuthToken(noSubject, API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(warn).toHaveBeenCalledTimes(1)
		expect(warn.mock.calls[0]?.[0]).toMatch(/^OAuth token rejected: .*exp/)
		expect(error).not.toHaveBeenCalled()
	})

	it("logs a JWKS failure as an auth backend outage and surfaces TransientAuthError", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		const token = await signToken()
		const failingKeySet = () =>
			Promise.reject(
				Object.assign(new Error("JWKS endpoint unavailable"), {
					code: "ERR_JWKS_TIMEOUT",
				}),
			)

		await expect(
			validateOAuthToken(token, API_URL, MCP_RESOURCE, failingKeySet),
		).rejects.toThrow(TransientAuthError)
		expect(error).toHaveBeenCalledTimes(1)
		expect(error.mock.calls[0]?.[0]).toBe(
			"Auth backend unavailable during OAuth token validation: JWKS fetch failed: JWKS endpoint unavailable",
		)
		expect(warn).not.toHaveBeenCalled()
	})

	it("rejects opaque API keys without an API request", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {})
		const fetchSpy = vi.fn()
		vi.stubGlobal("fetch", fetchSpy)

		await expect(
			validateOAuthToken("sm_test", API_URL, MCP_RESOURCE, keySet),
		).resolves.toBeNull()
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	it("surfaces on-demand session failures to the calling tool", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(new Response(null, { status: 403 })),
		)

		await expect(fetchSession("token", API_URL)).rejects.toMatchObject({
			status: 403,
		})
	})

	function sessionResponse() {
		return Response.json({
			user: { id: "user_test", email: "test@example.com" },
			org: { id: "org_test" },
			role: "owner",
			accessType: "full",
			scope: { type: "full", permission: "write" },
		})
	}

	it("validates an sm_ API key via the session endpoint", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(sessionResponse())
		vi.stubGlobal("fetch", fetchSpy)
		const key = "sm_valid_key_0123456789abcdef"

		await expect(validateApiKey(key, API_URL)).resolves.toEqual({
			userId: "user_test",
			organizationId: "org_test",
			bearerToken: key,
			scopes: [],
		})
		expect(fetchSpy).toHaveBeenCalledWith(
			`${API_URL}/session`,
			expect.objectContaining({
				headers: { Authorization: `Bearer ${key}` },
			}),
		)
	})

	it("caches a validated API key within the TTL", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(sessionResponse())
		vi.stubGlobal("fetch", fetchSpy)
		const key = "sm_cached_key_0123456789abcdef"

		await validateApiKey(key, API_URL)
		await validateApiKey(key, API_URL)
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	})

	it("rejects an API key the session endpoint refuses", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		const fetchSpy = vi
			.fn()
			.mockResolvedValue(new Response(null, { status: 401 }))
		vi.stubGlobal("fetch", fetchSpy)

		await expect(
			validateApiKey("sm_revoked_key_0123456789abcdef", API_URL),
		).resolves.toBeNull()
		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(fetchSpy.mock.calls[0]?.[0]).toBe(`${API_URL}/session`)
		expect(warn).toHaveBeenCalledTimes(1)
		expect(warn).toHaveBeenCalledWith(
			"API key rejected: Session request failed with status 401",
		)
		expect(error).not.toHaveBeenCalled()
	})

	it("rejects malformed API keys without an API request", async () => {
		const fetchSpy = vi.fn()
		vi.stubGlobal("fetch", fetchSpy)

		await expect(validateApiKey("sm_short", API_URL)).resolves.toBeNull()
		await expect(validateApiKey("not_a_key", API_URL)).resolves.toBeNull()
		expect(fetchSpy).not.toHaveBeenCalled()
	})

	it("surfaces a 500 from the session endpoint as TransientAuthError, not invalid token", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
		)

		await expect(
			validateApiKey("sm_outage_key_0123456789abcdef", API_URL),
		).rejects.toThrow(TransientAuthError)
		expect(error).toHaveBeenCalledTimes(1)
		expect(error.mock.calls[0]?.[0]).toBe(
			"Auth backend unavailable during API key validation: Session endpoint returned 500",
		)
		expect(warn).not.toHaveBeenCalled()
	})

	it("surfaces a session-endpoint timeout as TransientAuthError", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
		const error = vi.spyOn(console, "error").mockImplementation(() => {})
		vi.stubGlobal(
			"fetch",
			vi.fn().mockRejectedValue(
				Object.assign(new Error("The operation was aborted"), {
					name: "TimeoutError",
				}),
			),
		)

		await expect(
			validateApiKey("sm_timeout_key_0123456789abcd", API_URL),
		).rejects.toThrow(TransientAuthError)
		expect(error).toHaveBeenCalledTimes(1)
		expect(warn).not.toHaveBeenCalled()
	})
})
