import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register as registerDocuments } from "./list-documents"
import { register as registerMemories } from "./list-memories"
import { errorResult } from "./types"

afterEach(() => {
	vi.restoreAllMocks()
})

it.each([
	"documents",
	"memories",
])("list_%s preserves the requested limit if the API omits it", async (kind) => {
	const name = `list_${kind}`
	const fields =
		kind === "documents"
			? { title: null, type: "text", summary: null }
			: { memory: "note", version: 1, isLatest: true, isForgotten: false }
	const system = {
		status: "done",
		createdAt: "2026-12-01T00:00:00.000Z",
		updatedAt: "2026-12-01T00:00:00.000Z",
	}
	const rows = Array.from({ length: 51 }, (_, index) => ({
		id: String(index + 1),
		system,
		...fields,
	}))
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		const currentPage = Number(url.searchParams.get("page"))
		const limit = Number(url.searchParams.get("limit"))
		return Response.json({
			[kind]: rows.slice((currentPage - 1) * limit, currentPage * limit),
			pagination: {
				currentPage,
				totalItems: rows.length,
				totalPages: Math.ceil(rows.length / limit),
			},
		})
	})

	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const register = kind === "documents" ? registerDocuments : registerMemories
	register({
		server,
		resolveNamespace: async () => "test-space",
		getClient: () =>
			new SupermemoryClient("fixture", "test-space", "http://api.example.test"),
		errorResult,
	} as unknown as Parameters<typeof register>[0])
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	try {
		const call = async (page: number) => {
			const result = await client.callTool({
				name,
				arguments: { page, limit: 50 },
			})
			expect(result.isError).toBeFalsy()
			expect(result.structuredContent).toMatchObject({
				pagination: { currentPage: page, limit: 50 },
			})
			return (result.content as { text: string }[])[0]?.text ?? ""
		}
		expect(await call(1)).toContain(`call ${name} with page: 2, limit: 50.`)
		const last = await call(2)
		expect(last).toContain("[51]")
		expect(last).not.toContain("More available")
	} finally {
		await client.close()
	}
})
