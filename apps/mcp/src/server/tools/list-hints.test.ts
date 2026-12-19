import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register as registerListDocuments } from "./list-documents"
import { register as registerListMemories } from "./list-memories"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"
const system = {
	createdAt: "2026-12-01T00:00:00.000Z",
	updatedAt: "2026-12-01T00:00:00.000Z",
}

function item(type: "documents" | "memories", i: number) {
	return type === "documents"
		? {
				id: `doc-${i}`,
				title: `Document ${i}`,
				type: "text",
				summary: null,
				url: null,
				system: { ...system, status: "done" },
			}
		: {
				id: `mem-${i}`,
				memory: `Memory ${i}`,
				metadata: {},
				isStatic: false,
				isInference: false,
				isLatest: true,
				isForgotten: false,
				version: 1,
				system,
			}
}

// A space with `total` items of each type; `sendLimit: false` leaves limit out of the pagination, which the API may do.
async function connect(total: number, { sendLimit = true } = {}) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		const type = url.pathname.match(/^\/ns\/fixture\/list\/(\w+)$/)?.[1]
		if (type !== "documents" && type !== "memories") {
			throw new Error(`unexpected request ${url.pathname}`)
		}
		const page = Number(url.searchParams.get("page"))
		const limit = Number(url.searchParams.get("limit"))
		const items = Array.from({ length: total }, (_, i) => item(type, i))
		return Response.json({
			[type]: items.slice((page - 1) * limit, page * limit),
			pagination: {
				currentPage: page,
				...(sendLimit ? { limit } : {}),
				totalItems: total,
				totalPages: Math.ceil(total / limit),
			},
		})
	})
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const deps = {
		server,
		getClient: (namespace?: string) =>
			new SupermemoryClient("token", namespace, baseUrl),
		resolveNamespace: async (namespace?: string) => namespace ?? "fixture",
		errorResult,
	} as unknown as Parameters<typeof registerListDocuments>[0]
	registerListDocuments(deps)
	registerListMemories(deps)
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	const call = async (name: string, args: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: args })
		return (result.content as { text: string }[])[0]?.text ?? ""
	}
	return { call, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

for (const [tool, prefix] of [
	["list_documents", "doc"],
	["list_memories", "mem"],
] as const) {
	it(`${tool}: the next-page hint keeps the limit the client asked for`, async () => {
		const { call, close } = await connect(25)
		try {
			const text = await call(tool, { limit: 10 })
			expect(text).toContain(`call ${tool} with page: 2, limit: 10.`)
		} finally {
			await close()
		}
	})

	// 5 is not the default of 10: a hint without the limit sends page 2 at 10 a page, past items 5 to 9.
	it(`${tool}: following the hints from limit 5 reaches every item once`, async () => {
		const { call, close } = await connect(25)
		try {
			const seen: string[] = []
			let args: Record<string, unknown> = { limit: 5 }
			for (let calls = 0; calls < 10; calls++) {
				const text = await call(tool, args)
				seen.push(...(text.match(new RegExp(`${prefix}-\\d+`, "g")) ?? []))
				const hint = text.match(
					new RegExp(`call ${tool} with page: (\\d+)(?:, limit: (\\d+))?`),
				)
				if (!hint) break
				args = {
					page: Number(hint[1]),
					...(hint[2] ? { limit: Number(hint[2]) } : {}),
				}
			}
			expect(seen).toEqual(
				Array.from({ length: 25 }, (_, i) => `${prefix}-${i}`),
			)
		} finally {
			await close()
		}
	})

	it(`${tool}: the hint keeps the limit when the API leaves it out of the pagination`, async () => {
		const { call, close } = await connect(25, { sendLimit: false })
		try {
			const text = await call(tool, { limit: 10 })
			expect(text).toContain(`call ${tool} with page: 2, limit: 10.`)
		} finally {
			await close()
		}
	})
}
