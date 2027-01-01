import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register } from "./get-document"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"

// v5 list_memories items carry no document ID (the API's list response has none), so get_document must not send the model there for one.
async function connect() {
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json({ error: "Not found" }, { status: 404 }),
	)
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	register({
		server,
		resolveNamespace: async (ns?: string) => ns ?? "notes",
		getClient: (ns?: string) => new SupermemoryClient("token", ns, baseUrl),
		errorResult,
	} as unknown as Parameters<typeof register>[0])
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	return client
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("get_document does not point at list_memories for document IDs", async () => {
	const client = await connect()
	try {
		const { tools } = await client.listTools()
		const input = tools.find((tool) => tool.name === "get_document")
			?.inputSchema.properties?.documentId as { description?: string }
		expect(input.description).toContain("list_documents")
		expect(input.description).not.toContain("list_memories")

		const missing = await client.callTool({
			name: "get_document",
			arguments: { documentId: "nope", namespace: "notes" },
		})
		const text = (missing.content as { text: string }[])[0]?.text ?? ""
		expect(missing.isError).toBe(true)
		expect(text).toContain('No document with ID "nope"')
		expect(text).not.toContain("list_memories")
	} finally {
		await client.close()
	}
})
