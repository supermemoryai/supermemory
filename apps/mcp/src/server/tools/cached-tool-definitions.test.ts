import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import * as getDocument from "./get-document"
import * as listNamespaces from "./list-namespaces"
import releasedTools from "./released-tools.json"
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
	}
	const current = new McpServer({ name: "current", version: "1" })
	listNamespaces.register({ ...deps, server: current } as never)
	getDocument.register({ ...deps, server: current } as never)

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

it("keeps the released result shapes for calls without paging arguments", async () => {
	const content = "a".repeat(450_001)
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
					totalItems: 150,
					totalPages: 3,
				},
			})
		}
		return Response.json({
			id: "doc-1",
			title: "Long document",
			type: "text",
			summary: null,
			content,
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
		await expect(
			client.callTool({ name: "list_spaces", arguments: { page: 1 } }),
		).rejects.toThrow()
		expect((spaces.content as { text: string }[])[0]?.text).toContain(
			"call list_spaces with page: 2, limit: 50",
		)

		const document = await client.callTool({
			name: "get_document",
			arguments: { documentId: "doc-1" },
		})
		expect(document.isError).toBeFalsy()
		const shown = (
			document.structuredContent as {
				document: { content: string; contentTruncated: boolean }
			}
		).document
		expect(shown.contentTruncated).toBe(true)
		expect(content.startsWith(shown.content ?? "")).toBe(true)
		expect(document.structuredContent).not.toHaveProperty("document.nextOffset")
		expect((document.content as { text: string }[])[0]?.text).toContain(
			`call get_document with offset: ${shown.content?.length}`,
		)
	} finally {
		await client.close()
	}
})
