import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import { register as registerGetDocument } from "./get-document"
import { register as registerSaveMemory } from "./save-memory"
import { errorResult } from "./types"

const baseUrl = "http://api.example.test"

// The API accepts a saved text as a document (POST /ns/{ns}/document) and serves it back under the same ID.
async function connect() {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init)
		const { pathname } = new URL(request.url)
		if (request.method === "POST" && pathname === "/ns/notes/document") {
			return Response.json({ id: "doc-1", status: "queued" })
		}
		if (request.method === "GET" && pathname === "/ns/notes/document/doc-1") {
			return Response.json({
				id: "doc-1",
				title: "Saved note",
				type: "text",
				summary: null,
				content: "Prefers TypeScript",
				url: null,
				metadata: {},
				system: {
					status: "done",
					createdAt: "2026-12-01T00:00:00.000Z",
					updatedAt: "2026-12-01T00:00:00.000Z",
				},
			})
		}
		return Response.json({ error: "Not found" }, { status: 404 })
	})
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const deps = {
		server,
		resolveNamespace: async (namespace?: string) => namespace ?? "notes",
		getClient: (namespace?: string) =>
			new SupermemoryClient("token", namespace, baseUrl),
		errorResult,
	} as unknown as Parameters<typeof registerSaveMemory>[0]
	registerSaveMemory(deps)
	registerGetDocument(deps)
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	const call = async (name: string, args: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: args })
		const text = (result.content as { text: string }[])[0]?.text ?? ""
		return { result, text }
	}
	return { call, close: () => client.close() }
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("save-memory calls the ID it returns a document ID, and get_document opens it", async () => {
	const { call, close } = await connect()
	try {
		const saved = await call("save-memory", {
			content: "Prefers TypeScript",
			namespace: "notes",
		})
		expect(saved.result.isError).toBeFalsy()
		expect(saved.text).toContain("Document ID: doc-1")
		expect(saved.result.structuredContent).toMatchObject({
			view: "save-success",
			id: "doc-1",
		})

		const opened = await call("get_document", {
			documentId: "doc-1",
			namespace: "notes",
		})
		expect(opened.result.isError).toBeFalsy()
		expect(opened.text).toContain("Prefers TypeScript")
	} finally {
		await close()
	}
})
