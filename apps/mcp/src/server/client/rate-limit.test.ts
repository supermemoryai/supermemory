import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "."

const client = () =>
	new SupermemoryClient("fixture", "test-space", "http://api.example.test")

const rateLimited = () =>
	Response.json(
		{ error: "Rate limit exceeded", code: "RATE_LIMITED" },
		{ status: 429, headers: { "Retry-After": "45" } },
	)

afterEach(() => {
	vi.restoreAllMocks()
})

it.each([
	["getDocument", () => client().getDocument("doc-1")],
	["listMemoryEntries", () => client().listMemoryEntries()],
	["listDocuments", () => client().listDocuments()],
	["listNamespaces", () => client().listNamespaces()],
	["getProfile", () => client().getProfile()],
	["search", () => client().search("tea", "memories")],
	["searchRanked", () => client().searchRanked("tea", "hybrid")],
	["createMemory", () => client().createMemory("Likes tea")],
	["forgetByIds", () => client().forgetByIds(["mem-1"])],
] as const)("%s reports a rate limit without waiting or asking again", async (_, call) => {
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async () => rateLimited())
	await expect(call()).rejects.toMatchObject({
		message: expect.stringContaining(
			"Rate limit exceeded. Wait 45 seconds before trying again.",
		),
		status: 429,
	})
	expect(fetchSpy).toHaveBeenCalledTimes(1)
})

it("sends a save once when the connection drops", async () => {
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("Network connection lost."))
	await expect(client().createMemory("Likes tea")).rejects.toThrow(
		"Create memory request failed: Network connection lost.",
	)
	expect(fetchSpy).toHaveBeenCalledTimes(1)
})

it("reports a rate limit hit while resolving a memory ID, not a missing document", async () => {
	vi.spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json({}, { status: 404 }))
		.mockResolvedValueOnce(rateLimited())
	await expect(client().getDocument("mem-1")).rejects.toMatchObject({
		message: "Rate limit exceeded. Wait 45 seconds before trying again.",
		status: 429,
	})
})
