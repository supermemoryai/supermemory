import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, onTestFinished, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-profile"
import { errorResult, MAX_STRUCTURED_BYTES } from "./types"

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

it("returns full bucket entries alongside stable and recent strings by default", async () => {
	const buckets = {
		preferences: [
			fact("Dark mode"),
			{ id: "aggregated_0_123", memory: "Prefers concise answers" },
		],
		work: [],
	}
	const { call, requests, tool } = await connect({
		static: [fact("Engineer")],
		dynamic: [fact("Travelling")],
		buckets,
	})
	expect(tool?.inputSchema.properties?.buckets).toMatchObject({ type: "array" })
	const result = await call({})
	expect(result.structuredContent).toStrictEqual({
		namespace: "active",
		containerTag: "active",
		profile: { static: ["Engineer"], dynamic: ["Travelling"], buckets },
	})
	expect(result.content).toEqual([
		{
			type: "text",
			text: [
				"## Stable Context",
				"- Engineer",
				"## Recent Context",
				"- Travelling",
				"## Bucket: preferences",
				"- [m1] Dark mode",
				"- [aggregated_0_123] Prefers concise answers",
				"## Bucket: work",
				"No facts returned.",
			].join("\n"),
		},
	])
	expect(requests).toEqual([
		{ method: "POST", url: `${baseUrl}/ns/active/profile`, body: {} },
	])
})

it("selects named topics in one space without losing bucket-only facts", async () => {
	const memory = "Trip 🗺️".repeat(1000)
	const { call, requests } = await connect({
		static: [],
		dynamic: [],
		buckets: { trip_plans: [fact(memory)], work: [fact("Other topic")] },
	})
	const result = await call({ namespace: "travel", buckets: ["trip_plans"] })
	expect(result.structuredContent).toStrictEqual({
		namespace: "travel",
		containerTag: "travel",
		profile: {
			static: [],
			dynamic: [],
			buckets: { trip_plans: [fact(memory)] },
		},
	})
	expect(result.content).toEqual([
		{ type: "text", text: `## Bucket: trip_plans\n- [m1] ${memory}` },
	])
	expect(requests).toEqual([
		{
			method: "POST",
			url: `${baseUrl}/ns/travel/profile`,
			body: { buckets: ["trip_plans"] },
		},
	])
})

it("handles missing buckets and the legacy space alias", async () => {
	const { call } = await connect({ static: [], dynamic: [] })
	const result = await call({ containerTag: "team" })
	expect(result.structuredContent).toStrictEqual({
		namespace: "team",
		containerTag: "team",
		profile: { static: [], dynamic: [], buckets: {} },
	})
	expect(result.content).toEqual([
		{
			type: "text",
			text: "No profile facts are available for this space yet.",
		},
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
		"all",
		"work",
		["*"],
	]) {
		expect((await call({ buckets })).isError).toBe(true)
	}
	expect(requests).toEqual([])
})

it("returns an actionable error rather than clipping a large profile", async () => {
	const long = fact("x".repeat(MAX_STRUCTURED_BYTES))
	const { call } = await connect({
		static: [],
		dynamic: [],
		buckets: { work: [long], goals: [fact("Run a 10K")] },
	})
	const result = await call({})
	expect(result.isError).toBe(true)
	expect(result.structuredContent).toBeUndefined()
	expect(result.content[0]).toMatchObject({
		text: expect.stringContaining("Request fewer buckets"),
	})
	const retry = await call({ buckets: ["goals"] })
	expect(retry.structuredContent).toMatchObject({
		profile: { buckets: { goals: [fact("Run a 10K")] } },
	})
})
