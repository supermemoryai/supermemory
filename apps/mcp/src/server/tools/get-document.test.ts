import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { jsonPrefixEnd } from "../format"
import { register } from "./get-document"
import { getDocumentOutputSchema } from "./output-schemas"
import {
	ERROR_STATUS_META_KEY,
	errorResult,
	jsonByteLength,
	MAX_RESULT_CHARS,
	MAX_STRUCTURED_BYTES,
} from "./types"

const baseUrl = "http://api.example.test"

async function connectWithDocument(
	content: string | null,
	{
		summary = null,
		title = "Long document",
		upstream,
		memoryLookup,
	}: {
		summary?: string | null
		title?: string
		upstream?: Response
		memoryLookup?: Response
	} = {},
) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		if (memoryLookup && url.pathname === "/ns/test-space/document/mem-1") {
			return Response.json({}, { status: 404 })
		}
		if (memoryLookup && url.pathname === "/ns/test-space/memories/mem-1") {
			expect(url.searchParams.get("include")).toBe("documents")
			return memoryLookup.clone()
		}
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
		const bytes = jsonByteLength(result.structuredContent)
		return { result, text, size, bytes }
	}
	const readAll = async () => {
		let read = ""
		let offset: number | null = 0
		const slices: string[] = []
		while (offset !== null) {
			const { result, text, size, bytes } = await call({ offset })
			expect(result.isError).toBeFalsy()
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
			expect(bytes).toBeLessThanOrEqual(MAX_STRUCTURED_BYTES)
			const { document } = getDocumentOutputSchema.parse(
				result.structuredContent,
			)
			expect(document.contentLength).toBe(content?.length)
			expect(document.contentTruncated).toBe(document.nextOffset !== null)
			expect(document.content?.isWellFormed()).toBe(true)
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
			if (document.nextOffset != null) {
				expect(bytes).toBeGreaterThan(MAX_STRUCTURED_BYTES - 40)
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

async function readByMemoryId(memoryLookup: Response) {
	const { call, close } = await connectWithDocument("Source text", {
		memoryLookup,
	})
	try {
		return await call({ documentId: "mem-1" })
	} finally {
		await close()
	}
}

it("reports a failed memory lookup when resolving a legacy memory ID", async () => {
	const { result, text } = await readByMemoryId(
		Response.json({ error: "Access denied" }, { status: 403 }),
	)
	expect(result.isError).toBe(true)
	expect(text).toBe("Error: Access denied")
	expect(result._meta?.[ERROR_STATUS_META_KEY]).toBe(403)
})

it.each([
	["missing memory", Response.json({}, { status: 404 })],
	["memory without a source", Response.json({ id: "mem-1" })],
] as const)("keeps the unknown ID guidance for a %s", async (_, response) => {
	const { result, text } = await readByMemoryId(response)
	expect(result.isError).toBe(true)
	expect(text).toContain('No document with ID "mem-1" in space "test-space"')
})

it("reads the source document for a memory ID from an older search", async () => {
	const { result } = await readByMemoryId(
		Response.json({ included: { document: { id: "doc-1" } } }),
	)
	expect(result.isError).toBeFalsy()
	expect(result.structuredContent).toMatchObject({
		document: { id: "doc-1", content: "Source text" },
	})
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

it("never splits an emoji across parts and starts an offset inside one a unit earlier", async () => {
	const full = `${"a".repeat(69_999)}😀Z${"😀".repeat(60_000)}`
	const { call, readAll, close } = await connectWithDocument(full)
	try {
		const { read, slices } = await readAll()
		expect(read).toBe(full)
		for (const slice of slices) expect(slice.isWellFormed()).toBe(true)
		const { result } = await call({ offset: 70_000 })
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content?.startsWith("😀Z")).toBe(true)
	} finally {
		await close()
	}
})

it("reads a Chinese document in full parts on character boundaries", async () => {
	const full = "汉字，中文。".repeat(15_000)
	const { readAll, close } = await connectWithDocument(full)
	try {
		expect((await readAll()).read).toBe(full)
	} finally {
		await close()
	}
})

it("returns nextOffset whenever more remains, with or without offset", async () => {
	const full = "p".repeat(30_000)
	const { call, close } = await connectWithDocument(full)
	try {
		const paged = getDocumentOutputSchema.parse(
			(await call({ offset: 0 })).result.structuredContent,
		).document
		expect(paged).toMatchObject({
			contentTruncated: true,
			contentLength: 30_000,
			nextOffset: paged.content?.length,
		})
		expect(paged.content?.length).toBeGreaterThan(23_000)
		const plain = getDocumentOutputSchema.parse(
			(await call({})).result.structuredContent,
		).document
		expect(plain.content).toBe("p".repeat(plain.content?.length ?? 0))
		expect(plain).toMatchObject({
			contentTruncated: true,
			contentLength: 30_000,
			nextOffset: plain.content?.length,
		})
	} finally {
		await close()
	}
})

it("budgets escaped JSON, so control characters and a terminal spinner read in full", async () => {
	const spinner = Array.from(
		{ length: 10_000 },
		(_, i) => `\r\u001b[K${"|/-\\"[i % 4]}`,
	).join("")
	for (const full of ["\u0001".repeat(50_000), spinner]) {
		const { readAll, close } = await connectWithDocument(full)
		try {
			expect((await readAll()).read).toBe(full)
		} finally {
			await close()
			vi.restoreAllMocks()
		}
	}
})

it("leaves room for content after a long escaped summary and title", async () => {
	const full = '"Y","N",'.repeat(20_000)
	const { readAll, call, close } = await connectWithDocument(full, {
		summary: "\u0001".repeat(4_000),
		title: "汉".repeat(1_000),
	})
	try {
		expect((await readAll()).read).toBe(full)
		const { document } = getDocumentOutputSchema.parse(
			(await call({})).result.structuredContent,
		)
		expect(document.title).toBe(`${"汉".repeat(161)} ... [truncated]`)
		expect(document.summary).toBe(`${"\u0001".repeat(664)} ... [truncated]`)
	} finally {
		await close()
	}
})

it("replaces lone surrogates so every part is well-formed and offsets still line up", async () => {
	const full = `${"a".repeat(23_997)}\uD800A\uDC00${"b".repeat(30_000)}`
	const { readAll, close } = await connectWithDocument(full)
	try {
		expect((await readAll()).read).toBe(full.toWellFormed())
	} finally {
		await close()
	}
})

it("returns whitespace-only content instead of reporting it absent", async () => {
	const { call, close } = await connectWithDocument(" ".repeat(70_001))
	try {
		const { result } = await call({ offset: 0 })
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.content).toBe(" ".repeat(document.nextOffset ?? 0))
		expect(document.nextOffset).toBeGreaterThan(23_000)
		expect(document.contentLength).toBe(70_001)
	} finally {
		await close()
	}
})

it("returns a short document whole, without a paging note", async () => {
	const { call, close } = await connectWithDocument("Short note.")
	try {
		const plain = await call({})
		expect(plain.result.structuredContent).not.toHaveProperty(
			"document.nextOffset",
		)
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
		for (const offset of [11, 12]) {
			const { result, text } = await call({ offset })
			expect(result.isError).toBe(true)
			expect(text).toBe(
				`Error: Offset ${offset} is past the end of this document's content (11 characters).`,
			)
		}
		expect((await call({ offset: 10 })).result.isError).toBeFalsy()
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
		const { document } = getDocumentOutputSchema.parse(result.structuredContent)
		expect(document.title).toBe(`${"t".repeat(484)} ... [truncated]`)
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
		const { result, text } = await call({})
		expect(result.isError).toBe(true)
		expect(text).toBe(`Error: ${"e".repeat(2_000)} ... [truncated]`)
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
			const { size, bytes } = await call(offset === undefined ? {} : { offset })
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
			expect(bytes).toBeLessThanOrEqual(MAX_STRUCTURED_BYTES)
		} finally {
			await close()
			vi.restoreAllMocks()
		}
	}
})

it("counts each code point at the bytes JSON.stringify gives the text that is sent", () => {
	for (const char of [
		"a",
		'"',
		"\\",
		"/",
		"\b",
		"\t",
		"\n",
		"\f",
		"\r",
		"\u000b",
		"\u0000",
		"\u001f",
		"\u007f",
		"\u0080",
		"é",
		"\u07ff",
		"\u0800",
		"\u2028",
		"\uffff",
		"😀",
		"\uD800",
		"\uDC00",
	]) {
		const bytes = Buffer.byteLength(JSON.stringify(char.toWellFormed())) - 2
		expect(jsonPrefixEnd(char, 0, bytes)).toBe(char.length)
		expect(jsonPrefixEnd(char, 0, bytes - 1)).toBe(0)
	}
})

it("sends an upstream error with a lone surrogate as well-formed text", async () => {
	const { call, close } = await connectWithDocument("unused", {
		upstream: Response.json(
			{ error: `${"e".repeat(12)}\uD800x` },
			{ status: 400 },
		),
	})
	try {
		const { result, text } = await call({})
		expect(result.isError).toBe(true)
		expect(text).toBe(`Error: ${"e".repeat(12)}\uFFFDx`)
	} finally {
		await close()
	}
})
