import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { listSpacesOutputSchema } from "../../shared/types"
import { SupermemoryClient } from "../client"
import * as getDocument from "./get-document"
import * as listNamespaces from "./list-namespaces"
import { getDocumentOutputSchema } from "./output-schemas"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"

const releasedListSpacesOutput = listSpacesOutputSchema.pick({
	spaces: true,
	count: true,
})
const releasedGetDocumentOutput = getDocumentOutputSchema.extend({
	document: getDocumentOutputSchema.shape.document.omit({
		contentLength: true,
		nextOffset: true,
	}),
})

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

	const released = new McpServer({ name: "released", version: "1" })
	const unused = async () => ({ content: [] })
	released.registerTool(
		"list_spaces",
		{
			inputSchema: releasedListSpacesOutput.pick({}),
			outputSchema: releasedListSpacesOutput,
		},
		unused,
	)
	released.registerTool(
		"get_document",
		{
			inputSchema: releasedGetDocumentOutput.pick({ namespace: true }),
			outputSchema: releasedGetDocumentOutput,
		},
		unused,
	)

	const [clientSide, proxyFront] = InMemoryTransport.createLinkedPair()
	const [currentBack, currentServerSide] = InMemoryTransport.createLinkedPair()
	const [releasedBack, releasedServerSide] =
		InMemoryTransport.createLinkedPair()
	await current.connect(currentServerSide)
	await released.connect(releasedServerSide)
	const dropReleasedReplies = new Set<string | number>()
	proxyFront.onmessage = (message) => {
		const { id, method } = message as Message
		if (method === "tools/list") return void releasedBack.send(message)
		if (method === "initialize" || method?.startsWith("notifications/")) {
			if (id !== undefined) dropReleasedReplies.add(id)
			void releasedBack.send(message)
		}
		void currentBack.send(message)
	}
	currentBack.onmessage = (message) => void proxyFront.send(message)
	releasedBack.onmessage = (message) => {
		const { id } = message as Message
		if (id !== undefined && dropReleasedReplies.delete(id)) return
		void proxyFront.send(message)
	}
	await Promise.all([
		proxyFront.start(),
		currentBack.start(),
		releasedBack.start(),
	])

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
				namespaces: Array.from({ length: 100 }, (_, i) => ({
					id: `id-${i}`,
					namespace: `space-${i}`,
					description: null,
					documentCount: 0,
					memoryCount: 0,
					system: { createdAt: "2026-12-01", updatedAt: "2026-12-01" },
				})),
				pagination: {
					currentPage: 1,
					limit: 100,
					totalItems: 150,
					totalPages: 2,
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
		expect((spaces.content as { text: string }[])[0]?.text).toContain(
			"call list_spaces with page: 2, limit: 100",
		)

		const document = await client.callTool({
			name: "get_document",
			arguments: { documentId: "doc-1" },
		})
		expect(document.isError).toBeFalsy()
		const { document: shown } = releasedGetDocumentOutput.parse(
			document.structuredContent,
		)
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
