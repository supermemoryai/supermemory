import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { listSpacesOutputSchema } from "../../shared/types"
import { SupermemoryClient } from "../client"
import { register } from "./list-namespaces"
import { errorResult, MAX_RESULT_CHARS } from "./types"

const baseUrl = "http://api.example.test"

async function connectWithNamespaces(
	total: number,
	description: string | null = null,
) {
	const stored = Array.from({ length: total }, (_, i) => ({
		id: `ns-id-${i}`,
		namespace: `space-${i}`,
		description,
		documentCount: i,
		memoryCount: 0,
		system: {
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-01T00:00:00.000Z",
		},
	}))
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const url = new URL(new Request(input, init).url)
			expect(url.pathname).toBe("/ns")
			const page = Number(url.searchParams.get("page"))
			const limit = Number(url.searchParams.get("limit"))
			return Response.json({
				namespaces: stored.slice((page - 1) * limit, page * limit),
				pagination: {
					currentPage: page,
					limit,
					totalItems: total,
					totalPages: Math.ceil(total / limit),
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
		const size = JSON.stringify({
			content: result.content,
			structuredContent: result.structuredContent,
		}).length
		return {
			result,
			text,
			size,
			output: listSpacesOutputSchema
				.partial({ pagination: true })
				.parse(result.structuredContent),
		}
	}
	return { call, fetchSpy, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("pages through more than 100 spaces to the last page", async () => {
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
			expect(output.spaces).toHaveLength(100)
			expect(text).toContain(`call list_spaces with page: ${page + 1}`)
			page++
		}
		expect(page).toBe(3)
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

it("keeps 100 spaces with long descriptions under the cap", async () => {
	const { call, close } = await connectWithNamespaces(
		100,
		'"quoted"\n'.repeat(200),
	)
	try {
		for (const args of [{}, { page: 1 }]) {
			const { result, size, output } = await call(args)
			expect(result.isError).toBeFalsy()
			expect(output.count).toBe(100)
			expect(size).toBeLessThanOrEqual(MAX_RESULT_CHARS)
		}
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
			limit: 100,
			totalItems: 0,
			totalPages: 0,
		})
	} finally {
		await close()
	}
})
