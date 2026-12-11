import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-document"
import { getDocumentOutputSchema } from "./output-schemas"
import { ANALYTICS_RESERVE_CHARS, errorResult, MAX_RESULT_CHARS } from "./types"

const baseUrl = "http://api.example.test"

async function connectWithDocument(
	content: string | null,
	{
		summary = null,
		title = "Long document",
		upstream,
	}: { summary?: string | null; title?: string; upstream?: Response } = {},
) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		expect(url.pathname).toBe("/ns/test-space/document/doc-1")
		if (upstream) return upstream.clone()
		return Response.json({
			id: "doc-1",
			title,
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
		const size = JSON.stringify(result).length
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
			expect(document.contentLength).toBe(content?.length)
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
	const { readAll, close } = await connectWithDocument(full, {
		summary: "s".repeat(65_000),
	})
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

it("caps a result with no content and a very long title", async () => {
	const { call, close } = await connectWithDocument(null, {
		title: "t".repeat(70_000),
	})
	try {
		const { result, size } = await call({})
		expect(result.isError).toBeFalsy()
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	} finally {
		await close()
	}
})

it("caps a whitespace-only summary", async () => {
	const { call, close } = await connectWithDocument("Short note.", {
		summary: " ".repeat(150_000),
	})
	try {
		const { result, size } = await call({})
		expect(result.isError).toBeFalsy()
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	} finally {
		await close()
	}
})

it("caps a very long upstream error", async () => {
	const { call, close } = await connectWithDocument("unused", {
		upstream: Response.json({ error: "e".repeat(140_000) }, { status: 400 }),
	})
	try {
		const { result, size, text } = await call({})
		expect(result.isError).toBe(true)
		expect(text).toContain("eeee")
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	} finally {
		await close()
	}
})

it("returns the rest of the document in one call when it fits", async () => {
	const probe = await connectWithDocument("y")
	const overhead = (await probe.call({ offset: 0 })).size - 2
	await probe.close()
	vi.restoreAllMocks()
	const budget = MAX_RESULT_CHARS - ANALYTICS_RESERVE_CHARS
	const full = "y".repeat(Math.floor((budget - overhead - 10) / 2))
	const { call, close } = await connectWithDocument(full)
	try {
		const { result, size } = await call({ offset: 0 })
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content).toBe(full)
		expect(document.nextOffset).toBeNull()
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	} finally {
		await close()
	}
})

it("returns an emoji that fits after a very long title instead of failing", async () => {
	const full = `😀${"x".repeat(45)}`
	const { call, close } = await connectWithDocument(full, {
		title: "t".repeat(59_736),
	})
	try {
		const { result, size } = await call({ offset: 0 })
		expect(result.isError).toBeFalsy()
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content?.startsWith("😀")).toBe(true)
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
	} finally {
		await close()
	}
})

it("never returns more than the cap for random oversized fields", async () => {
	let seed = 1974
	const random = () => {
		seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
		return seed / 2_147_483_648
	}
	const pieces = ["a", " ", '"', "\\", "\n", "😀", "\u0001", "é"]
	const text = (max: number) => {
		const unit = pieces[Math.floor(random() * pieces.length)] ?? "a"
		return unit.repeat(Math.floor((random() * max) / unit.length))
	}
	for (let run = 0; run < 25; run++) {
		const content = random() < 0.2 ? null : text(300_000)
		const { call, close } = await connectWithDocument(content, {
			title: text(200_000),
			summary: random() < 0.3 ? null : text(200_000),
		})
		try {
			const offset =
				content && random() < 0.5
					? Math.floor(random() * content.length)
					: undefined
			const { size } = await call(offset === undefined ? {} : { offset })
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
		} finally {
			await close()
			vi.restoreAllMocks()
		}
	}
})

it("does not serialize the whole remainder of a multi-megabyte document", async () => {
	const { call, close } = await connectWithDocument("m".repeat(4_500_000))
	const stringify = JSON.stringify
	let largest = 0
	const spy = vi.spyOn(JSON, "stringify").mockImplementation((...args) => {
		const text = stringify(...(args as Parameters<typeof stringify>))
		const value = args[0]
		if (Array.isArray((value as { content?: unknown } | null)?.content)) {
			largest = Math.max(largest, text.length)
		}
		return text
	})
	try {
		const { result } = await call({ offset: 1_000_000 })
		spy.mockRestore()
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content?.length).toBeGreaterThan(0)
		expect(largest).toBeLessThanOrEqual(3 * MAX_RESULT_CHARS)
	} finally {
		spy.mockRestore()
		await close()
	}
})
