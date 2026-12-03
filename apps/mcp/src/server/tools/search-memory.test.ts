import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { searchMemoryOutputSchema } from "./output-schemas"
import { register } from "./search-memory"
import { errorResult } from "./types"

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
	const started = new Set<string>()
	const gate = Promise.withResolvers<void>()
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const req = new Request(input, init)
			expect(req.url).toBe(`${baseUrl}/ns/test-space/search`)
			const body = (await req.json()) as {
				query: string
				searchMode: string
				limit: number
			}
			expect(body).toMatchObject({
				query: expect.any(String),
				threshold: 0.6,
				include: { documents: true },
			})
			started.add(body.searchMode)
			await gate.promise
			const isMemory = body.searchMode === "memories"
			expect(body.limit).toBe(isMemory ? 10 : 15)
			if (!isMemory && body.query.endsWith("down"))
				return Response.json({ error: "unavailable" }, { status: 503 })
			const duplicate = { ...chunks[0], chunk: 'Fact "0"' }
			const hits = isMemory ? memories : [duplicate, ...chunks]
			return Response.json({
				results: body.query.startsWith("absent")
					? []
					: hits.slice(0, body.limit),
				searchTime: isMemory ? 5 : 8,
			})
		})
	try {
		await server.connect(serverTransport)
		await client.connect(clientTransport)
		await client.listTools()
		const args = { namespace: "test-space", query: "handbook" }
		const call = (args: Record<string, unknown>) =>
			client.callTool({ name: "search_memory", arguments: args })
		const pending = call({ ...args, includeStructuredPassages: true })
		await vi.waitFor(() =>
			expect(started).toEqual(new Set(["memories", "chunks"])),
		)
		gate.resolve()
		const current = await pending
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
			timing: 8,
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
		const partial = await call({
			...args,
			query: "chunks-down",
			includeStructuredPassages: true,
		})
		expect(partial.isError).not.toBe(true)
		expect(partial.structuredContent).toMatchObject({
			results: structured.results,
			total: 10,
		})
		expect(partial.structuredContent).not.toHaveProperty("passages")
		expect(partial.content[0]).toMatchObject({
			text: expect.stringContaining("Document passages were unavailable"),
		})
		const unavailable = await call({ ...args, query: "absent-down" })
		expect(unavailable.content[0]).toMatchObject({
			text: "No matching memories found.\nDocument passages were unavailable for this search.",
		})
		expect(fetchSpy).toHaveBeenCalledTimes(10)
	} finally {
		gate.resolve()
		fetchSpy.mockRestore()
		await client.close()
		await server.close()
	}
})
