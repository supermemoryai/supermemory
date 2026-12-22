import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, onTestFinished, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-profile"
import { getProfileOutputSchema } from "./output-schemas"
import {
	errorResult,
	jsonByteLength,
	MAX_RESULT_CHARS,
	MAX_STRUCTURED_BYTES,
} from "./types"

const fact = (memory: string) => ({ id: "m1", memory })
const baseUrl = "http://api.example.test"

async function connect(profile: object) {
	const requests: { method: string; url: string; body: unknown }[] = []
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const req = new Request(input, init)
			requests.push({
				method: req.method,
				url: req.url,
				body: await req.json(),
			})
			return Response.json({ profile })
		})
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	onTestFinished(async () => {
		fetchSpy.mockRestore()
		await client.close()
		await server.close()
	})
	register({
		server,
		getClient: (ns) => new SupermemoryClient("fixture", ns, baseUrl),
		resolveNamespace: async (ns) => ns ?? "active",
		errorResult,
	})
	const [front, back] = InMemoryTransport.createLinkedPair()
	await server.connect(back)
	await client.connect(front)
	const { tools } = await client.listTools()
	return {
		requests,
		tool: tools[0],
		call: (args: Record<string, unknown>) =>
			client.callTool({ name: "get_profile", arguments: args }),
	}
}

it("keeps the cached shape by default and sends only selected names in the named space", async () => {
	const { call, requests } = await connect({
		static: [fact("Engineer")],
		dynamic: [fact("Travelling")],
		buckets: { preferences: [fact("Dark mode")], work: [fact("Other topic")] },
	})
	const legacy = await call({})
	expect(legacy.structuredContent).toStrictEqual({
		namespace: "active",
		containerTag: "active",
		profile: { static: ["Engineer"], dynamic: ["Travelling"] },
	})
	const text = "## Stable Context\n- Engineer\n## Recent Context\n- Travelling"
	expect(legacy.content).toEqual([{ type: "text", text }])

	const selected = await call({ namespace: "team", buckets: ["preferences"] })
	expect(selected.structuredContent).toStrictEqual({
		namespace: "team",
		containerTag: "team",
		profile: {
			static: ["Engineer"],
			dynamic: ["Travelling"],
			buckets: { preferences: ["Dark mode"] },
		},
	})
	expect(selected.content).toEqual([
		{ type: "text", text: `${text}\n## Bucket: preferences\n- Dark mode` },
	])
	expect(requests).toEqual([
		{ method: "POST", url: `${baseUrl}/ns/active/profile`, body: {} },
		{
			method: "POST",
			url: `${baseUrl}/ns/team/profile`,
			body: { buckets: ["preferences"] },
		},
	])
})

it("advertises discovery and shows bucket-only profiles without sending a sentinel", async () => {
	const { call, requests, tool } = await connect({
		static: [],
		dynamic: [],
		buckets: {
			trip_plans: [fact("Visit Kyoto")],
			all: [fact("A literal name")],
			work: [],
		},
	})
	expect(tool?.inputSchema.properties?.buckets).toMatchObject({
		description: expect.stringContaining('"all"'),
	})
	const result = await call({ containerTag: "travel", buckets: "all" })
	expect(result.structuredContent).toMatchObject({
		namespace: "travel",
		profile: {
			buckets: {
				trip_plans: ["Visit Kyoto"],
				all: ["A literal name"],
				work: [],
			},
		},
	})
	expect(result.content).toEqual([
		{
			type: "text",
			text: "## Bucket: trip_plans\n- Visit Kyoto\n## Bucket: all\n- A literal name\n## Bucket: work\nNo facts returned.",
		},
	])
	const named = await call({ buckets: ["all"] })
	expect(getProfileOutputSchema.parse(named.structuredContent).profile).toEqual(
		{
			static: [],
			dynamic: [],
			buckets: { all: ["A literal name"] },
		},
	)
	expect(requests).toEqual([
		{ method: "POST", url: `${baseUrl}/ns/travel/profile`, body: {} },
		{
			method: "POST",
			url: `${baseUrl}/ns/active/profile`,
			body: { buckets: ["all"] },
		},
	])
})

it("handles an absent bucket map without inventing facts", async () => {
	const { call } = await connect({ static: [], dynamic: [] })
	const result = await call({ buckets: ["unknown"] })
	expect(
		getProfileOutputSchema.parse(result.structuredContent).profile,
	).toEqual({
		static: [],
		dynamic: [],
		buckets: {},
	})
	expect(result.content).toEqual([
		{ type: "text", text: "No buckets returned for this request." },
	])
})

it("rejects invalid selectors before calling the profile API", async () => {
	const { call, requests } = await connect({})
	for (const buckets of [
		[],
		[""],
		["  "],
		["Work"],
		["-work"],
		["a".repeat(65)],
		["static"],
		["dynamic"],
		["work", "work"],
		Array.from({ length: 51 }, (_, i) => `b${i}`),
		null,
		"work",
		["*"],
	]) {
		expect((await call({ buckets })).isError).toBe(true)
	}
	expect(requests).toEqual([])
})

it("retains every topic and marks shortened sections within the escaped JSON budget", async () => {
	const long = fact('🗺️"\\\u0001'.repeat(5_000))
	const buckets = Object.fromEntries(
		Array.from({ length: 50 }, (_, i) => [`topic-${i}`, [long]]),
	)
	const { call } = await connect({
		static: [fact("Engineer")],
		dynamic: Array(5_000).fill(fact("Recent")),
		buckets,
	})
	const result = await call({ buckets: "all" })
	expect(jsonByteLength(result.structuredContent)).toBeLessThanOrEqual(
		MAX_STRUCTURED_BYTES,
	)
	expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	const { profile } = getProfileOutputSchema.parse(result.structuredContent)
	expect(profile.static).toEqual(["Engineer"])
	expect(profile.dynamic.at(-1)).toMatch(/\[truncated\]$/)
	expect(Object.keys(profile.buckets ?? {})).toEqual(Object.keys(buckets))
	for (const [value] of Object.values(profile.buckets ?? {})) {
		expect(value).toMatch(/^🗺️.*\[truncated\]$/)
		expect(value?.isWellFormed()).toBe(true)
	}
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("[truncated]"),
	})
})
