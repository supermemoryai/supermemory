import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { searchMemoryOutputSchema } from "./output-schemas"
import { register } from "./search-memory"
import { errorResult, jsonByteLength, MAX_STRUCTURED_BYTES } from "./types"

const actor = {
	userId: "user-1",
	organizationId: "org-1",
	bearerToken: "fixture",
}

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

it("answers repeat out-of-credits calls itself for a minute, per caller", async () => {
	vi.useFakeTimers({ toFake: ["Date"] })
	const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json(
			{
				error: "Search query limit reached",
				details: "You've run out of credits. Top up to continue.",
			},
			{ status: 402 },
		),
	)
	try {
		const baseUrl = "http://api.example.test"
		const api = new SupermemoryClient("unfunded", "test-space", baseUrl)
		await expect(api.search("handbook")).rejects.toThrow(
			"Retrying will not help: stop and tell the user",
		)
		await expect(api.search("handbook")).rejects.toMatchObject({
			status: 402,
		})
		expect(fetchSpy).toHaveBeenCalledTimes(1)

		fetchSpy.mockImplementation(async () =>
			Response.json({ results: [], searchTime: 0 }),
		)
		const other = new SupermemoryClient("funded", "test-space", baseUrl)
		await expect(other.search("handbook")).resolves.toMatchObject({
			results: [],
		})
		await expect(api.search("handbook")).rejects.toMatchObject({
			status: 402,
		})
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		vi.advanceTimersByTime(60_001)
		await expect(api.search("handbook")).resolves.toMatchObject({
			results: [],
		})
		expect(fetchSpy).toHaveBeenCalledTimes(3)
	} finally {
		fetchSpy.mockRestore()
		vi.useRealTimers()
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
		actor,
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
		expect(structured.results?.map((r) => r.id)).toEqual(
			memories.slice(0, 10).map((m) => m.id),
		)
		expect(structured.total).toBe(10)
		expect(structured.passages).toHaveLength(5)
		expect(structured).not.toHaveProperty("chunks")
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

async function connectSearch(
	answer: (namespace: string, body: Record<string, unknown>) => Response,
) {
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const baseUrl = "http://api.example.test"
	register({
		server,
		actor,
		resolveNamespace: async (ns) => ns ?? "default",
		getClient: (ns) => new SupermemoryClient("fixture", ns, baseUrl),
		errorResult,
	})
	const bodies: Record<string, unknown>[] = []
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const req = new Request(input, init)
			const body = (await req.json()) as Record<string, unknown>
			bodies.push(body)
			const namespace = new URL(req.url).pathname.split("/")[2] ?? ""
			return answer(namespace, body)
		})
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	return {
		bodies,
		call: (args: Record<string, unknown>) =>
			client.callTool({ name: "search_memory", arguments: args }),
		close: async () => {
			fetchSpy.mockRestore()
			await client.close()
			await server.close()
		},
	}
}

const chunkHits = (count: number, text: (i: number) => string) =>
	Array.from({ length: count }, (_, i) => ({
		id: `chunk-${i}`,
		chunk: text(i),
		similarity: 0.9 - i / 1000,
		included: { document: { id: `doc-${i % 3}`, title: "Book" } },
	}))

it("pages through a fixed top 100 of passages within the byte budget, with no gaps or repeats", async () => {
	const long = (i: number) => `passage ${i} «é» "q" ${"x✓".repeat(1500)}`
	const search = await connectSearch(() =>
		Response.json({ results: chunkHits(73, long), searchTime: 3 }),
	)
	try {
		const ranks: number[] = []
		let cursor: string | undefined
		let pages = 0
		do {
			const result = await search.call({
				query: "frameworks",
				namespace: "books",
				searchMode: "chunks",
				limit: 50,
				...(cursor && { cursor }),
			})
			const structured = searchMemoryOutputSchema.parse(
				result.structuredContent,
			)
			expect(jsonByteLength(structured)).toBeLessThanOrEqual(
				MAX_STRUCTURED_BYTES,
			)
			expect(structured.matched).toBe(73)
			expect(structured.passages).toBeUndefined()
			for (const passage of structured.chunks ?? []) {
				const rank = passage.rank ?? 0
				expect(passage.text).toMatch(new RegExp(`^passage ${rank - 1} `))
				ranks.push(rank)
			}
			cursor = structured.nextCursor ?? undefined
			pages++
		} while (cursor && pages < 10)
		expect(ranks).toEqual(Array.from({ length: 73 }, (_, i) => i + 1))
		expect(pages).toBeGreaterThan(1)
		for (const body of search.bodies) {
			expect(body).toMatchObject({ searchMode: "chunks", limit: 100 })
		}
	} finally {
		await search.close()
	}
})

it("binds a cursor to its search and passes filters to v5 before ranking", async () => {
	const search = await connectSearch(() =>
		Response.json({
			results: chunkHits(30, (i) => `passage ${i}`),
			searchTime: 1,
		}),
	)
	try {
		const first = await search.call({
			query: "frameworks",
			namespace: "books",
			searchMode: "chunks",
			limit: 10,
			filter: { field: "author", value: "Jane Doe" },
		})
		expect(search.bodies[0]).toMatchObject({
			searchMode: "chunks",
			filter: { field: "author", operator: "eq", value: "Jane Doe" },
		})
		const cursor = (first.structuredContent as { nextCursor: string })
			.nextCursor
		for (const changed of [
			{ searchMode: "chunks", filter: { field: "author", value: "John Roe" } },
			{ searchMode: "hybrid", filter: { field: "author", value: "Jane Doe" } },
		]) {
			const other = await search.call({
				query: "frameworks",
				namespace: "books",
				cursor,
				...changed,
			})
			expect(other.isError).toBe(true)
		}
		expect(search.bodies).toHaveLength(1)
	} finally {
		await search.close()
	}
})

it("labels each namespace's results and reports a failing namespace without hiding the others", async () => {
	const search = await connectSearch((namespace) =>
		namespace === "locked"
			? Response.json({ error: "Access restricted" }, { status: 403 })
			: Response.json({
					results: chunkHits(2, (i) => `${namespace} passage ${i}`),
					searchTime: 2,
				}),
	)
	try {
		const result = await search.call({
			query: "frameworks",
			namespaces: ["books", "locked", "books", "notes"],
		})
		const structured = searchMemoryOutputSchema.parse(result.structuredContent)
		expect(structured.groups?.map((group) => group.namespace)).toEqual([
			"books",
			"locked",
			"notes",
		])
		expect(structured.groups?.[0]?.chunks[0]?.text).toBe("books passage 0")
		expect(structured.groups?.[1]?.error).toBe(
			"This connection does not have access to this space.",
		)
		expect(structured.groups?.[2]?.chunks[0]?.text).toBe("notes passage 0")
		expect(search.bodies).toHaveLength(3)
		const text = (result.content as { text: string }[])[0]?.text ?? ""
		expect(text).toContain("## Space: locked\nSearch failed:")

		const allFailed = await search.call({
			query: "frameworks",
			namespaces: ["locked"],
		})
		expect(allFailed.isError).toBe(true)
	} finally {
		await search.close()
	}
})

it("keeps the legacy keys but shortens an oversized default result to the budget", async () => {
	const search = await connectSearch(() =>
		Response.json({
			results: [
				...chunkHits(8, () => "é".repeat(5_000)),
				...Array.from({ length: 12 }, (_, i) => ({
					id: `memory-${i}`,
					memory: "ü".repeat(6_300),
					similarity: 0.8,
				})),
			],
			searchTime: 1,
		}),
	)
	try {
		for (const includeStructuredPassages of [false, true]) {
			const result = await search.call({
				query: "frameworks",
				namespace: "books",
				includeStructuredPassages,
			})
			expect(result.isError).toBeFalsy()
			expect(Object.keys(result.structuredContent ?? {}).sort()).toEqual(
				[
					"containerTag",
					"namespace",
					"query",
					"results",
					"total",
					"timing",
					...(includeStructuredPassages ? ["passages"] : []),
				].sort(),
			)
			expect(jsonByteLength(result.structuredContent)).toBeLessThanOrEqual(
				MAX_STRUCTURED_BYTES,
			)
		}
	} finally {
		await search.close()
	}
})

it("returns groups for an explicit one-space list", async () => {
	const search = await connectSearch(() =>
		Response.json({ results: chunkHits(2, (i) => `p${i}`), searchTime: 1 }),
	)
	try {
		const result = await search.call({
			query: "frameworks",
			namespaces: ["books", "books"],
		})
		const structured = searchMemoryOutputSchema.parse(result.structuredContent)
		expect(structured.groups?.map((group) => group.namespace)).toEqual([
			"books",
		])
		expect(search.bodies).toHaveLength(1)
	} finally {
		await search.close()
	}
})

it("searches every space once when namespace and namespaces are both sent", async () => {
	const search = await connectSearch((namespace) =>
		Response.json({
			results: chunkHits(2, (i) => `${namespace} passage ${i}`),
			searchTime: 1,
		}),
	)
	try {
		for (const [args, expected] of [
			[{ namespace: "books", namespaces: ["notes"] }, ["notes", "books"]],
			[{ namespace: "books", namespaces: ["books"] }, ["books"]],
			[
				{ namespace: "books", namespaces: ["notes", "books"] },
				["notes", "books"],
			],
			[{ containerTag: "books", namespaces: ["notes"] }, ["notes", "books"]],
			[
				{ namespace: "e", namespaces: ["a", "b", "c", "d", "e"] },
				["a", "b", "c", "d", "e"],
			],
		] as const) {
			search.bodies.length = 0
			const result = await search.call({ query: "frameworks", ...args })
			const structured = searchMemoryOutputSchema.parse(
				result.structuredContent,
			)
			expect(structured.groups?.map((group) => group.namespace)).toEqual(
				expected,
			)
			expect(search.bodies).toHaveLength(expected.length)
		}

		search.bodies.length = 0
		const tooMany = await search.call({
			query: "frameworks",
			namespace: "f",
			namespaces: ["a", "b", "c", "d", "e"],
		})
		expect(tooMany.isError).toBe(true)
		expect(tooMany.content[0]).toMatchObject({
			text: expect.stringContaining("at most 5"),
		})
		expect(search.bodies).toHaveLength(0)
	} finally {
		await search.close()
	}
})

it("continues a search of several spaces however the same spaces are named", async () => {
	const sizes: Record<string, number> = { books: 12, notes: 30, archive: 25 }
	const search = await connectSearch((namespace) =>
		Response.json({
			results: chunkHits(sizes[namespace] ?? 0, (i) => `${namespace} ${i}`),
			searchTime: 1,
		}),
	)
	try {
		const page = async (args: Record<string, unknown>) => {
			const result = await search.call({ query: "frameworks", ...args })
			return searchMemoryOutputSchema.parse(result.structuredContent)
		}
		const firstArgs = { namespace: "books", namespaces: ["notes", "archive"] }
		const first = await page(firstArgs)
		const second = await page({ ...firstArgs, cursor: first.nextCursor })
		for (const args of [
			firstArgs,
			{ namespace: "books", namespaces: ["archive", "notes"] },
			{ namespaces: ["books", "notes", "archive"] },
		]) {
			search.bodies.length = 0
			const third = await page({ ...args, cursor: second.nextCursor })
			const byName = Object.fromEntries(
				(third.groups ?? []).map((group) => [group.namespace, group]),
			)
			expect(third.rankingChanged).toBeUndefined()
			expect(byName.books?.exhausted).toBe(true)
			expect(byName.notes?.chunks[0]).toMatchObject({
				text: "notes 20",
				rank: 21,
			})
			expect(byName.archive?.chunks[0]).toMatchObject({
				text: "archive 20",
				rank: 21,
			})
			expect(search.bodies).toHaveLength(2)
		}
	} finally {
		await search.close()
	}
})

it("retries a space that failed mid-continuation from where it stopped", async () => {
	let failNotes = false
	const search = await connectSearch((namespace) =>
		namespace === "notes" && failNotes
			? Response.json({}, { status: 503 })
			: Response.json({
					results: chunkHits(30, (i) => `${namespace} ${i}`),
					searchTime: 1,
				}),
	)
	try {
		const page = async (cursor?: string) => {
			const result = await search.call({
				query: "frameworks",
				namespaces: ["books", "notes"],
				limit: 10,
				...(cursor && { cursor }),
			})
			return searchMemoryOutputSchema.parse(result.structuredContent)
		}
		const first = await page()
		failNotes = true
		const second = await page(first.nextCursor ?? undefined)
		expect(second.groups?.[1]?.error).toBeDefined()
		expect(second.groups?.[0]?.chunks[0]?.rank).toBe(11)
		failNotes = false
		const third = await page(second.nextCursor ?? undefined)
		expect(third.groups?.[0]?.chunks[0]?.rank).toBe(21)
		expect(third.groups?.[1]?.chunks[0]?.rank).toBe(11)
	} finally {
		await search.close()
	}
})

it("keeps a cursor usable after a failed continuation", async () => {
	let fail = false
	const search = await connectSearch(() =>
		fail
			? Response.json({}, { status: 503 })
			: Response.json({
					results: chunkHits(30, (i) => `books ${i}`),
					searchTime: 1,
				}),
	)
	try {
		const args = { query: "frameworks", namespace: "books", limit: 10 }
		const first = searchMemoryOutputSchema.parse(
			(await search.call(args)).structuredContent,
		)
		fail = true
		const failed = await search.call({ ...args, cursor: first.nextCursor })
		expect(failed.isError).toBe(true)
		fail = false
		const second = searchMemoryOutputSchema.parse(
			(await search.call({ ...args, cursor: first.nextCursor }))
				.structuredContent,
		)
		expect(second.chunks?.[0]?.rank).toBe(11)
	} finally {
		await search.close()
	}
})

it("refuses empty and tampered cursors without searching", async () => {
	const search = await connectSearch(() =>
		Response.json({ results: chunkHits(30, (i) => `p${i}`), searchTime: 1 }),
	)
	try {
		const args = { query: "frameworks", namespace: "books", limit: 10 }
		const first = await search.call(args)
		const cursor = (first.structuredContent as { nextCursor: string })
			.nextCursor
		const [version, binding, , offsets, prefixes] = JSON.parse(
			atob(cursor.replaceAll("-", "+").replaceAll("_", "/")),
		)
		expect([typeof offsets, typeof prefixes]).toEqual(["number", "string"])
		const encode = (value: unknown) =>
			btoa(JSON.stringify(value))
				.replaceAll("+", "-")
				.replaceAll("/", "_")
				.replace(/=+$/, "")
		for (const tampered of [
			"",
			encode([version, binding, 10, 0, prefixes]),
			encode([version, binding, 0, offsets, prefixes]),
			encode([version, binding, 500, offsets, prefixes]),
			encode([version, binding, 10, [-1], [""]]),
			encode([version, binding, 10, [500], prefixes]),
			encode([version, binding, 10, offsets, [12345678901]]),
			encode([version, binding, 10, offsets, prefixes, "extra"]),
		]) {
			const result = await search.call({ ...args, cursor: tampered })
			expect(result.isError).toBe(true)
		}
		expect(search.bodies).toHaveLength(1)
	} finally {
		await search.close()
	}
})

it("keeps reporting a space that was refused instead of calling it exhausted", async () => {
	const search = await connectSearch((namespace) =>
		namespace === "locked"
			? Response.json({ error: "Access restricted" }, { status: 403 })
			: Response.json({
					results: chunkHits(30, (i) => `${namespace} ${i}`),
					searchTime: 1,
				}),
	)
	try {
		const args = {
			query: "frameworks",
			namespaces: ["books", "locked"],
			limit: 10,
		}
		const first = searchMemoryOutputSchema.parse(
			(await search.call(args)).structuredContent,
		)
		const second = searchMemoryOutputSchema.parse(
			(await search.call({ ...args, cursor: first.nextCursor }))
				.structuredContent,
		)
		expect(second.groups?.[1]).toMatchObject({
			namespace: "locked",
			error: expect.stringContaining("failed earlier"),
		})
		expect(second.groups?.[1]?.exhausted).toBeUndefined()
		expect(search.bodies).toHaveLength(3)
	} finally {
		await search.close()
	}
})

it("ranks memories and chunks in one list, or one kind when searchMode asks", async () => {
	const hits = [
		{ id: "memory-0", memory: "Fact 0", similarity: 0.95 },
		...chunkHits(2, (i) => `passage ${i}`),
		{ id: "memory-1", memory: "Fact 1", similarity: 0.85 },
	]
	const search = await connectSearch((_namespace, body) =>
		Response.json({
			results: hits.filter((hit) =>
				body.searchMode === "memories"
					? "memory" in hit
					: body.searchMode === "chunks"
						? "chunk" in hit
						: true,
			),
			searchTime: 1,
		}),
	)
	try {
		const hybrid = searchMemoryOutputSchema.parse(
			(await search.call({ query: "frameworks", limit: 3 })).structuredContent,
		)
		expect(search.bodies[0]).toMatchObject({ searchMode: "hybrid", limit: 100 })
		expect(hybrid.results?.map((r) => [r.id, r.rank])).toEqual([
			["memory-0", 1],
		])
		expect(hybrid.chunks?.map((c) => [c.text, c.rank])).toEqual([
			["passage 0", 2],
			["passage 1", 3],
		])
		expect(hybrid.matched).toBe(4)
		expect(hybrid.nextCursor).toEqual(expect.any(String))

		const next = searchMemoryOutputSchema.parse(
			(
				await search.call({
					query: "frameworks",
					cursor: hybrid.nextCursor,
				})
			).structuredContent,
		)
		expect(next.results?.map((r) => [r.id, r.rank])).toEqual([["memory-1", 4]])
		expect(next.chunks).toEqual([])
		expect(next.nextCursor).toBeNull()

		const memories = searchMemoryOutputSchema.parse(
			(await search.call({ query: "frameworks", searchMode: "memories" }))
				.structuredContent,
		)
		expect(search.bodies.at(-1)).toMatchObject({ searchMode: "memories" })
		expect(memories.results?.map((r) => r.id)).toEqual(["memory-0", "memory-1"])
		expect(memories.chunks).toEqual([])
		expect(memories.total).toBe(2)
	} finally {
		await search.close()
	}
})

it("keeps passages beside memories when the old flag's result is shortened", async () => {
	const source = "d".repeat(255)
	const search = await connectSearch(() =>
		Response.json({
			results: [
				...Array.from({ length: 5 }, (_, i) => ({
					id: `chunk-${i}`,
					chunk: `chunk ${i} ${"é".repeat(3_000)}`,
					similarity: 0.9,
					included: { document: { id: source, title: "Book" } },
				})),
				...Array.from({ length: 10 }, (_, i) => ({
					id: `memory-${i}`,
					memory: "語".repeat(360),
					similarity: 0.8,
				})),
			],
			searchTime: 1,
		}),
	)
	try {
		const result = await search.call({
			query: "q".repeat(500),
			namespace: "books",
			includeStructuredPassages: true,
		})
		const structured = searchMemoryOutputSchema.parse(result.structuredContent)
		expect(jsonByteLength(structured)).toBeLessThanOrEqual(MAX_STRUCTURED_BYTES)
		expect(structured.passages?.map((p) => p.text.slice(0, 7))).toEqual(
			Array.from({ length: 5 }, (_, i) => `chunk ${i}`),
		)
		expect(structured).not.toHaveProperty("chunks")
		expect(structured.results?.length).toBeGreaterThan(0)
	} finally {
		await search.close()
	}
})
