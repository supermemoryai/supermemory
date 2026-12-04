import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { searchMemoryOutputSchema } from "./output-schemas"
import { register } from "./search-memory"
import { errorResult } from "./types"

it("returns a retryable search error without issuing another metered request", async () => {
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json({}, { status: 503 }))
		.mockResolvedValue(Response.json({ results: [], searchTime: 0 }))
	try {
		const api = new SupermemoryClient(
			"fixture",
			"test-space",
			"http://api.example.test",
		)
		await expect(api.search("handbook")).rejects.toThrow(
			"Search request failed",
		)
		expect(fetchSpy).toHaveBeenCalledTimes(1)
	} finally {
		fetchSpy.mockRestore()
	}
})

it("keeps passage IDs out of memory results and passages visible to cached clients", async () => {
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const baseUrl = "http://api.example.test"
	register({
		server,
		resolveNamespace: async (ns) => ns ?? "default",
		getClient: (ns) => new SupermemoryClient("fixture", ns, baseUrl),
		errorResult,
	})
	const memories = Array.from({ length: 12 }, (_, i) => ({
		id: `memory-${i}`,
		memory: `Fact ${i}`,
		similarity: 0.8,
	}))
	const excerpt = "Book passage ".repeat(300)
	const chunks = Array.from({ length: 8 }, (_, i) => ({
		id: `chunk-${i}`,
		chunk: excerpt,
		similarity: 0.9,
		included: { document: { id: "book", title: "Handbook" } },
	}))
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const req = new Request(input, init)
			expect(req.url).toBe(`${baseUrl}/ns/test-space/search`)
			const body = (await req.json()) as { query: string }
			expect(body).toMatchObject({
				searchMode: "hybrid",
				include: { documents: true },
			})
			return Response.json({
				results: body.query === "absent" ? [] : [...chunks, ...memories],
				searchTime: 5,
			})
		})
	try {
		await server.connect(serverTransport)
		await client.connect(clientTransport)
		await client.listTools()
		const args = { namespace: "test-space", query: "handbook" }
		const call = (args: Record<string, unknown>) =>
			client.callTool({ name: "search_memory", arguments: args })
		const current = await call({ ...args, includeStructuredPassages: true })
		const structured = searchMemoryOutputSchema.parse(current.structuredContent)
		expect(structured.results.map((r) => r.id)).toEqual(
			memories.slice(0, 10).map((m) => m.id),
		)
		expect(structured.total).toBe(10)
		expect(structured.passages).toHaveLength(5)
		for (const passage of structured.passages ?? []) {
			expect(passage).toEqual({
				text: `${excerpt.slice(0, 2000)}...`,
				similarity: 0.9,
				documentId: "book",
				title: "Handbook",
			})
		}
		const legacy = await call(args)
		expect(legacy.structuredContent).toEqual({
			query: "handbook",
			namespace: "test-space",
			containerTag: "test-space",
			results: structured.results,
			total: 10,
			timing: 5,
		})
		expect(legacy.content).toEqual(current.content)
		expect(legacy.content[0]).toMatchObject({
			type: "text",
			text: expect.stringContaining("## Matching document passages"),
		})
		expect(JSON.stringify(legacy.content)).not.toContain("chunk-")
		const empty = await call({
			...args,
			query: "absent",
			includeStructuredPassages: true,
		})
		expect(empty.structuredContent).toMatchObject({
			results: [],
			passages: [],
			total: 0,
		})
		expect(empty.content[0]).toMatchObject({
			text: "No matching memories or document passages found.",
		})
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	} finally {
		fetchSpy.mockRestore()
		await client.close()
		await server.close()
	}
})
