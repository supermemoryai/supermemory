import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-document"
import { getDocumentOutputSchema } from "./output-schemas"
import { errorResult, MAX_RESULT_CHARS } from "./types"

const baseUrl = "http://api.example.test"

async function connectWithDocument(
	content: string,
	summary: string | null = null,
) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		expect(url.pathname).toBe("/ns/test-space/document/doc-1")
		return Response.json({
			id: "doc-1",
			title: "Long document",
			type: "text",
			summary,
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
		const size = JSON.stringify({
			content: result.content,
			structuredContent: result.structuredContent,
		}).length
		return { result, text, size }
	}
	const readAll = async () => {
		let read = ""
		let offset: number | null = 0
		const slices: string[] = []
		while (offset !== null) {
			const { result, text, size } = await call({ offset })
			expect(result.isError).toBeFalsy()
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
			const { document } = getDocumentOutputSchema.parse(
				result.structuredContent,
			)
			expect(document.contentLength).toBe(content.length)
			expect(document.contentTruncated).toBe(document.nextOffset !== null)
			if (document.nextOffset != null) {
				expect(document.nextOffset).toBe(
					offset + (document.content?.length ?? 0),
				)
				expect(text).toContain(
					`More available - call get_document with offset: ${document.nextOffset}.`,
				)
			} else {
				expect(text).toContain("End of document.")
			}
			slices.push(document.content ?? "")
			read += document.content ?? ""
			offset = document.nextOffset ?? null
		}
		return { read, slices }
	}
	return { call, readAll, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("reads a long document in full by offset, each result under the cap", async () => {
	const full = Array.from({ length: 450_001 }, (_, i) =>
		String.fromCharCode(97 + (i % 26)),
	).join("")
	const { readAll, close } = await connectWithDocument(full)
	try {
		const { read, slices } = await readAll()
		expect(read).toBe(full)
		expect(slices.length).toBeGreaterThan(1)
	} finally {
		await close()
	}
})

it("keeps a CSV body, which doubles when escaped, under the cap", async () => {
	const full = '"x",'.repeat(60_000)
	const { readAll, close } = await connectWithDocument(full)
	try {
		expect((await readAll()).read).toBe(full)
	} finally {
		await close()
	}
})

it("keeps a document with a long summary under the cap", async () => {
	const full = "b".repeat(200_000)
	const { readAll, close } = await connectWithDocument(full, "s".repeat(65_000))
	try {
		expect((await readAll()).read).toBe(full)
	} finally {
		await close()
	}
})

it("never splits an emoji across slices and refuses an offset inside one", async () => {
	const full = `${"a".repeat(69_999)}😀Z${"😀".repeat(60_000)}`
	const { call, readAll, close } = await connectWithDocument(full)
	try {
		const { read, slices } = await readAll()
		expect(read).toBe(full)
		for (const slice of slices) expect(slice.isWellFormed()).toBe(true)
		const { result, text } = await call({ offset: 70_000 })
		expect(result.isError).toBe(true)
		expect(text).toContain("inside a character")
	} finally {
		await close()
	}
})

it("returns whitespace-only content instead of reporting it absent", async () => {
	const { call, close } = await connectWithDocument(" ".repeat(70_001))
	try {
		const { result } = await call({ offset: 0 })
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content?.length).toBeGreaterThan(0)
		expect(document.contentLength).toBe(70_001)
	} finally {
		await close()
	}
})

it("returns a short document whole, without a paging note", async () => {
	const { call, close } = await connectWithDocument("Short note.")
	try {
		const { result, text } = await call({ offset: 0 })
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
