import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import * as forgetMemory from "./forget-memory"
import * as getDocument from "./get-document"
import * as listNamespaces from "./list-namespaces"
import releasedTools from "./released-tools.json"
import * as searchMemory from "./search-memory"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"

type Message = { id?: string | number; method?: string }

// A client that cached the released tools/list keeps validating results against those output schemas.
async function connectWithReleasedDefinitions() {
	const deps = {
		getClient: (ns?: string) => new SupermemoryClient("fixture", ns, baseUrl),
		resolveNamespace: async (ns?: string) => ns ?? "test-space",
		getSession: async () => {
			throw new Error("no session")
		},
		errorResult,
		actor: { userId: "user-1", organizationId: "org-1", bearerToken: "t" },
	}
	const current = new McpServer({ name: "current", version: "1" })
	listNamespaces.register({ ...deps, server: current } as never)
	getDocument.register({ ...deps, server: current } as never)
	searchMemory.register({ ...deps, server: current } as never)
	forgetMemory.register({ ...deps, server: current } as never)

	const [clientSide, proxyFront] = InMemoryTransport.createLinkedPair()
	const [currentBack, currentServerSide] = InMemoryTransport.createLinkedPair()
	await current.connect(currentServerSide)
	proxyFront.onmessage = (message) => {
		const { id, method } = message as Message
		if (method !== "tools/list") return void currentBack.send(message)
		void proxyFront.send({
			jsonrpc: "2.0",
			id: id ?? 0,
			result: { tools: releasedTools },
		})
	}
	currentBack.onmessage = (message) => void proxyFront.send(message)
	await Promise.all([proxyFront.start(), currentBack.start()])

	const client = new Client({ name: "cached", version: "1" })
	await client.connect(clientSide)
	await client.listTools()
	return client
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("keeps the released shape for complete results and adds cursors only to incomplete ones", async () => {
	let totalSpaces = 50
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		if (url.pathname === "/ns") {
			return Response.json({
				namespaces: Array.from({ length: 50 }, (_, i) => ({
					id: `id-${i}`,
					namespace: `space-${i}`,
					description: null,
					documentCount: 0,
					memoryCount: 0,
					system: { createdAt: "2026-12-01", updatedAt: "2026-12-01" },
				})),
				pagination: {
					currentPage: 1,
					limit: 50,
					totalItems: totalSpaces,
					totalPages: Math.ceil(totalSpaces / 50),
				},
			})
		}
		return Response.json({
			id: "doc-1",
			title: "Document",
			type: "text",
			summary: null,
			content: url.pathname.endsWith("/long")
				? "a".repeat(450_001)
				: "Short note.",
			url: null,
			metadata: {},
			system: {
				status: "done",
				createdAt: "2026-12-01",
				updatedAt: "2026-12-01",
			},
		})
	})
	const client = await connectWithReleasedDefinitions()
	try {
		const spaces = await client.callTool({ name: "list_spaces", arguments: {} })
		expect(spaces.isError).toBeFalsy()
		expect(spaces.structuredContent).not.toHaveProperty("pagination")
		totalSpaces = 150
		await expect(
			client.callTool({ name: "list_spaces", arguments: {} }),
		).rejects.toThrow(
			"Structured content does not match the tool's output schema: data must NOT have additional properties",
		)

		const short = await client.callTool({
			name: "get_document",
			arguments: { documentId: "short" },
		})
		expect(short.isError).toBeFalsy()
		expect(short.structuredContent).toMatchObject({
			document: { content: "Short note.", contentTruncated: false },
		})
		expect(short.structuredContent).not.toHaveProperty("document.nextOffset")
		await expect(
			client.callTool({
				name: "get_document",
				arguments: { documentId: "long" },
			}),
		).rejects.toThrow("data/document must NOT have additional properties")
	} finally {
		await client.close()
	}
})

it("answers released search_memory calls, including the old passages flag, in the released shape", async () => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json({
			results: [
				{ id: "memory-1", memory: "Fact", similarity: 0.8 },
				{
					id: "chunk-1",
					chunk: "Passage",
					similarity: 0.9,
					included: { document: { id: "book", title: "Book" } },
				},
			],
			searchTime: 1,
		}),
	)
	const client = await connectWithReleasedDefinitions()
	try {
		for (const extra of [{}, { includeStructuredPassages: true }]) {
			const result = await client.callTool({
				name: "search_memory",
				arguments: { query: "facts", namespace: "test-space", ...extra },
			})
			expect(result.isError).toBeFalsy()
			expect(result.structuredContent).not.toHaveProperty("chunks")
		}
		const flagged = await client.callTool({
			name: "search_memory",
			arguments: { query: "facts", includeStructuredPassages: true },
		})
		expect(flagged.structuredContent).toMatchObject({
			passages: [{ text: "Passage", documentId: "book" }],
		})
	} finally {
		await client.close()
	}
})

it("names the latest memory ID of a superseded memory in the released forget_memory shape", async () => {
	const outdated =
		"This memory was updated by a newer version; use the latest version instead"
	let body: Record<string, unknown> = {
		count: 1,
		matches: [{ id: "other", memory: "Plays chess" }],
		errors: [
			{ id: "old", error: outdated },
			{ id: "gone", error: outdated },
			{ id: "missing", error: "Memory not found" },
		],
		superseded: [
			{ id: "old", latestMemoryId: "new" },
			{ id: "gone", latestMemoryId: null },
		],
	}
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json(body),
	)
	const client = await connectWithReleasedDefinitions()
	const forget = (ids: string[]) =>
		client.callTool({ name: "forget_memory", arguments: { ids } })
	try {
		const result = await forget(["old", "gone", "missing", "other"])
		expect(result.isError).toBeFalsy()
		const message = [
			"Forgot 1 memory.",
			'- other: "Plays chess"',
			"- old: not forgotten (a newer version of this memory exists; latest memory ID: new)",
			"- gone: not forgotten (a newer version replaced this memory, and no version of it is live now)",
			"- missing: not forgotten (Memory not found)",
			"To forget the current version, call forget_memory with the latest memory ID.",
		].join("\n")
		expect(result.content).toEqual([{ type: "text", text: message }])
		expect(result.structuredContent).toEqual({
			action: "forget",
			success: true,
			namespace: "test-space",
			containerTag: "test-space",
			message,
			id: "other",
			forgotten: [{ id: "other", memory: "Plays chess" }],
			errors: [
				{
					id: "old",
					error: "a newer version of this memory exists; latest memory ID: new",
				},
				{
					id: "gone",
					error:
						"a newer version replaced this memory, and no version of it is live now",
				},
				{ id: "missing", error: "Memory not found" },
			],
		})

		body = {
			count: 0,
			matches: [],
			errors: [{ id: "missing", error: "Memory not found" }],
		}
		const withoutSuperseded = await forget(["missing"])
		expect(withoutSuperseded.structuredContent).toMatchObject({
			success: false,
			message:
				"No memories were forgotten.\n- missing: not forgotten (Memory not found)",
			errors: [{ id: "missing", error: "Memory not found" }],
		})
	} finally {
		await client.close()
	}
})
