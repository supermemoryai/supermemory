import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { listSpacesOutputSchema } from "../../shared/types"
import { SupermemoryClient } from "../client"
import { register } from "./list-namespaces"
import {
	errorResult,
	jsonByteLength,
	MAX_RESULT_CHARS,
	MAX_STRUCTURED_BYTES,
} from "./types"

const baseUrl = "http://api.example.test"

async function connectWithNamespaces(
	total: number,
	description: string | null = null,
	{
		name = (i: number) => `space-${i}`,
		upstream,
		session,
		count = (i: number) => i,
		updatedAt = "2026-12-01T00:00:00.000Z",
		claimedTotal = total,
	}: {
		name?: (i: number) => string
		upstream?: Response
		session?: unknown
		count?: (i: number) => number
		updatedAt?: string
		claimedTotal?: number
	} = {},
) {
	const stored = Array.from({ length: total }, (_, i) => ({
		id: `ns-id-${i}`,
		namespace: name(i),
		description,
		documentCount: count(i),
		memoryCount: count(i),
		system: { createdAt: updatedAt, updatedAt },
	}))
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const url = new URL(new Request(input, init).url)
			expect(url.pathname).toBe("/ns")
			if (upstream) return upstream.clone()
			const page = Number(url.searchParams.get("page"))
			const limit = Number(url.searchParams.get("limit"))
			return Response.json({
				namespaces: stored.slice((page - 1) * limit, page * limit),
				pagination: {
					currentPage: page,
					limit,
					totalItems: claimedTotal,
					totalPages: Math.ceil(claimedTotal / limit),
				},
			})
		})
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	register({
		server,
		getClient: () => new SupermemoryClient("fixture", undefined, baseUrl),
		getSession: async () => {
			if (session) return session
			throw new Error("no session")
		},
		errorResult,
	} as unknown as Parameters<typeof register>[0])
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	const call = async (args: Record<string, unknown>) => {
		const result = await client.callTool({
			name: "list_spaces",
			arguments: args,
		})
		const text = (result.content as { text: string }[])[0]?.text ?? ""
		const size = JSON.stringify(result).length
		const bytes = jsonByteLength(result.structuredContent)
		const output = result.isError
			? { spaces: [], count: 0 }
			: listSpacesOutputSchema
					.partial({ pagination: true })
					.parse(result.structuredContent)
		return { result, text, size, bytes, output }
	}
	return { call, fetchSpy, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("pages through 250 spaces at 50 a page to the last page", async () => {
	const { call, close } = await connectWithNamespaces(250)
	try {
		const seen: string[] = []
		let page = 1
		for (;;) {
			const { output, text } = await call({ page })
			seen.push(...output.spaces.map((space) => space.namespace))
			const { pagination } = output
			if (!pagination) throw new Error("A paged call returns pagination")
			if (pagination.currentPage >= pagination.totalPages) {
				expect(output.spaces).toHaveLength(50)
				expect(text).not.toContain("More available")
				break
			}
			expect(output.spaces).toHaveLength(50)
			expect(text).toContain(
				`call list_spaces with page: ${page + 1}, limit: 50.`,
			)
			page++
		}
		expect(page).toBe(5)
		expect(new Set(seen).size).toBe(250)
		expect(seen.at(-1)).toBe("space-249")
	} finally {
		await close()
	}
})

it("honours a smaller limit and reports the page past the end as empty", async () => {
	const { call, close } = await connectWithNamespaces(25)
	try {
		const { output } = await call({ page: 3, limit: 10 })
		expect(output.spaces.map((space) => space.namespace)).toEqual(
			Array.from({ length: 5 }, (_, i) => `space-${20 + i}`),
		)
		expect(output.pagination).toEqual({
			currentPage: 3,
			limit: 10,
			totalItems: 25,
			totalPages: 3,
		})
		const past = await call({ page: 4, limit: 10 })
		expect(past.output.count).toBe(0)
		expect(past.text).toBe("No spaces on page 4 (3 pages total).")
	} finally {
		await close()
	}
})

it("follows the next-page hint with a smaller limit to every space", async () => {
	const { call, close } = await connectWithNamespaces(25)
	try {
		const seen: string[] = []
		let args: Record<string, unknown> = { limit: 10 }
		for (;;) {
			const { output, text } = await call(args)
			seen.push(...output.spaces.map((space) => space.namespace))
			const hint = text.match(/call list_spaces with page: (\d+), limit: (\d+)/)
			if (!hint) break
			args = { page: Number(hint[1]), limit: Number(hint[2]) }
		}
		expect(seen).toEqual(Array.from({ length: 25 }, (_, i) => `space-${i}`))
	} finally {
		await close()
	}
})

it("returns a default page of 50 worst-case spaces whole, with descriptions cut to 116 bytes", async () => {
	const name = (i: number) =>
		`tenant-${String(i).padStart(3, "0")}`.padEnd(100, "z")
	for (const [description, kept] of [
		["汉".repeat(200), "汉".repeat(33)],
		['"quoted"\n'.repeat(200), `${'"quoted"\n'.repeat(8)}"qu`],
		["\u0001".repeat(200), "\u0001".repeat(16)],
	]) {
		const { call, close } = await connectWithNamespaces(120, description, {
			name,
			count: () => Number.MAX_SAFE_INTEGER,
			updatedAt: "+275760-09-13T00:00:00.000Z",
			claimedTotal: Number.MAX_SAFE_INTEGER,
		})
		try {
			for (const args of [{}, { page: 1 }]) {
				const { result, bytes, output } = await call(args)
				expect(result.isError).toBeFalsy()
				expect(output.count).toBe(50)
				expect(output.spaces[0]?.description).toBe(`${kept} ... [truncated]`)
				expect(bytes).toBeLessThanOrEqual(MAX_STRUCTURED_BYTES)
			}
		} finally {
			await close()
			vi.restoreAllMocks()
		}
	}
})

it("returns the restart error when an explicit page is too large", async () => {
	const { call, close } = await connectWithNamespaces(50, null, {
		name: (i) => `${i}`.padEnd(400, "n"),
	})
	try {
		const { result, text } = await call({ page: 1, limit: 50 })
		expect(result.isError).toBe(true)
		expect(text).toBe(
			"Error: This page of spaces is too large to return. Call list_spaces again from page: 1 with a smaller limit, such as limit: 10.",
		)
		expect((await call({ page: 1, limit: 10 })).output.count).toBe(10)
	} finally {
		await close()
	}
})

it("returns an empty first page when the account has no spaces", async () => {
	const { call, close } = await connectWithNamespaces(0)
	try {
		const { result, text } = await call({})
		expect(result.structuredContent).toEqual({ spaces: [], count: 0 })
		expect(text).toBe("No spaces found.")
		const paged = await call({ page: 1 })
		expect(paged.output.pagination).toEqual({
			currentPage: 1,
			limit: 50,
			totalItems: 0,
			totalPages: 0,
		})
	} finally {
		await close()
	}
})

it("rejects a space key that is not valid text instead of changing it", async () => {
	const { call, close } = await connectWithNamespaces(3, null, {
		name: (i) => (i === 1 ? "bad-\uD800" : `space-${i}`),
	})
	try {
		const { result, text } = await call({})
		expect(result.isError).toBe(true)
		expect(text).toBe(
			"Error: The API returned a space key that is not valid text.",
		)
	} finally {
		await close()
	}
})

it("caps an empty first page that names an enormous session space", async () => {
	const { call, close } = await connectWithNamespaces(0, null, {
		session: {
			user: { id: "user-1" },
			accessType: "full",
			scope: { type: "scoped", permission: "write", tag: "q".repeat(140_000) },
		},
	})
	try {
		const { result, text } = await call({})
		expect(result.isError).toBe(true)
		expect(text).toBe("Error: No spaces found.")
	} finally {
		await close()
	}
})

it("caps a page holding one enormous namespace name", async () => {
	const { call, close } = await connectWithNamespaces(1, null, {
		name: () => "n".repeat(50_000),
	})
	try {
		const { result, size, text } = await call({})
		expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
		expect(result.isError).toBe(true)
		expect(text).toContain("too large")
	} finally {
		await close()
	}
})

it("caps a very long upstream error", async () => {
	const { call, close } = await connectWithNamespaces(0, null, {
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
	let seed = 4242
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
		const nameChars = random() < 0.2 ? 60_000 : 300
		const { call, close } = await connectWithNamespaces(
			1 + Math.floor(random() * 150),
			random() < 0.3 ? null : text(5_000),
			{ name: (i) => `${i}-${text(nameChars)}` },
		)
		try {
			const { size, bytes } = await call(random() < 0.5 ? {} : { page: 1 })
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
			expect(bytes).toBeLessThanOrEqual(MAX_STRUCTURED_BYTES)
		} finally {
			await close()
			vi.restoreAllMocks()
		}
	}
})
