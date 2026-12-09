import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-document"
import { getDocumentOutputSchema } from "./output-schemas"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"

async function connectWithDocument(content: string) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		expect(url.pathname).toBe("/ns/test-space/document/doc-1")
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
				createdAt: "2026-12-01T00:00:00.000Z",
				updatedAt: "2026-12-01T00:00:00.000Z",
			},
		})
	})
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	register({
		server,
		resolveNamespace: async (ns?: string) => ns ?? "test-space",
		getClient: (ns?: string) => new SupermemoryClient("fixture", ns, baseUrl),
		errorResult,
	} as unknown as Parameters<typeof register>[0])
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	const call = async (args: Record<string, unknown>) => {
		const result = await client.callTool({
			name: "get_document",
			arguments: { documentId: "doc-1", ...args },
		})
		const text = (result.content as { text: string }[])[0]?.text ?? ""
		return { result, text }
	}
	return { call, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("reads a document longer than one 70,000-character slice in full by offset", async () => {
	const full = Array.from({ length: 450_001 }, (_, i) =>
		String.fromCharCode(97 + (i % 26)),
	).join("")
	const { call, close } = await connectWithDocument(full)
	try {
		let read = ""
		let offset: number | null = 0
		const offsets: number[] = []
		while (offset !== null) {
			offsets.push(offset)
			const { result, text } = await call({ offset })
			const { document } = getDocumentOutputSchema.parse(
				result.structuredContent,
			)
			expect(document.contentLength).toBe(450_001)
			read += document.content ?? ""
			expect(document.contentTruncated).toBe(document.nextOffset !== null)
			if (document.nextOffset === null) {
				expect(document.content).toHaveLength(30_001)
				expect(text).toContain(
					"[Characters 420000-450001 of 450001. End of document.]",
				)
			} else {
				expect(text).toContain(
					`More available - call get_document with offset: ${document.nextOffset}.`,
				)
			}
			offset = document.nextOffset
		}
		expect(offsets).toEqual([
			0, 70_000, 140_000, 210_000, 280_000, 350_000, 420_000,
		])
		expect(read).toBe(full)
	} finally {
		await close()
	}
})

it("returns a short document whole, without a paging note", async () => {
	const { call, close } = await connectWithDocument("Short note.")
	try {
		const { result, text } = await call({})
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document).toMatchObject({
			content: "Short note.",
			contentTruncated: false,
			contentLength: 11,
			nextOffset: null,
		})
		expect(text).not.toContain("[Characters")
	} finally {
		await close()
	}
})

it("refuses an offset past the end of the content", async () => {
	const { call, close } = await connectWithDocument("Short note.")
	try {
		const { result, text } = await call({ offset: 11 })
		expect(result.isError).toBe(true)
		expect(text).toContain("Offset 11 is past the end")
	} finally {
		await close()
	}
})
