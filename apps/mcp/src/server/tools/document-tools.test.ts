import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import * as addMemory from "./add-memory"
import * as deleteDocument from "./delete-document"
import { errorResult, type ToolDeps } from "./types"

async function connect(answer: (request: Request) => Response) {
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const deps = {
		server,
		resolveNamespace: async (ns?: string) => ns ?? "notes",
		getClient: (ns?: string) =>
			new SupermemoryClient("fixture", ns, "http://api.example.test"),
		errorResult,
	} as unknown as ToolDeps
	for (const tool of [addMemory, deleteDocument]) tool.register(deps)
	const requests: { method: string; path: string; body: unknown }[] = []
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const request = new Request(input, init)
			requests.push({
				method: request.method,
				path: new URL(request.url).pathname,
				body: await request.clone().json(),
			})
			return answer(request)
		})
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	return {
		requests,
		call: (name: string, args: Record<string, unknown>) =>
			client.callTool({ name, arguments: args }),
		close: async () => {
			fetchSpy.mockRestore()
			await client.close()
			await server.close()
		},
	}
}

it("saves under the caller's ID with metadata", async () => {
	const session = await connect(() =>
		Response.json({ id: "notes/plan.md", status: "queued" }),
	)
	try {
		const saved = await session.call("add_memory", {
			content: "Q3 plan",
			id: "notes/plan.md",
			metadata: { title: "Q3 plan", tags: ["planning"] },
		})
		expect(saved.structuredContent).toMatchObject({ id: "notes/plan.md" })
		expect(session.requests).toEqual([
			{
				method: "POST",
				path: "/ns/notes/document",
				body: {
					content: "Q3 plan",
					id: "notes/plan.md",
					metadata: {
						title: "Q3 plan",
						tags: ["planning"],
						sm_source: "supermemory-mcp",
					},
				},
			},
		])
	} finally {
		await session.close()
	}
})

it("deletes once without retrying and reports what was not deleted", async () => {
	let status = 503
	const session = await connect(() =>
		status === 503
			? Response.json({}, { status })
			: Response.json({
					count: 1,
					errors: [{ id: "missing", error: "Document not found" }],
				}),
	)
	try {
		const failed = await session.call("delete_document", {
			documentIds: ["a"],
		})
		expect(failed.isError).toBe(true)
		expect(session.requests).toHaveLength(1)
		status = 200
		const partial = await session.call("delete_document", {
			documentIds: ["a", "missing", "a"],
		})
		expect(partial.isError).toBeFalsy()
		expect(partial.structuredContent).toMatchObject({
			deleted: 1,
			errors: [{ id: "missing", error: "Document not found" }],
		})
		expect(session.requests[1]).toEqual({
			method: "DELETE",
			path: "/ns/notes/document",
			body: { ids: ["a", "missing"] },
		})
	} finally {
		await session.close()
	}
})

it("never retries a write that names a document, and keeps IDs exactly as given", async () => {
	const session = await connect(() => Response.json({}, { status: 503 }))
	try {
		const saved = await session.call("add_memory", {
			content: "more",
			id: " book ",
		})
		const deleted = await session.call("delete_document", {
			documentIds: [" book "],
		})
		expect(saved.isError).toBe(true)
		expect(deleted.isError).toBe(true)
		expect(session.requests.map((r) => [r.method, r.path])).toEqual([
			["POST", "/ns/notes/document"],
			["DELETE", "/ns/notes/document"],
		])
		expect(session.requests[0]?.body).toMatchObject({ id: " book " })
		expect(session.requests[1]?.body).toEqual({ ids: [" book "] })
	} finally {
		await session.close()
	}
})

it("refuses ambiguous or unsafe document writes before calling the API", async () => {
	const session = await connect(() => Response.json({ count: 1, errors: [] }))
	try {
		for (const [name, args] of [
			["add_memory", { content: "x", id: "HRFMv35tEKWghDzSSMzsR7" }],
			["add_memory", { content: "x", metadata: {} }],
			["add_memory", { content: "x", id: "note", namespaces: ["b"] }],
			["add_memory", { content: "x", namespaces: ["b"] }],
			["add_memory", { content: "x", id: "note", containerTags: ["b"] }],
			[
				"add_memory",
				{ content: "x", id: "note", namespace: "a", containerTag: "b" },
			],
			["delete_document", { documentIds: ["HRFMv35tEKWghDzSSMzsR7 "] }],
			["add_memory", { content: "x", metadata: { sm_source: "me" } }],
			["delete_document", { documentIds: ["a"], namespaces: ["b"] }],
			["delete_document", { documentIds: ["a"], containerTag: "b" }],
			[
				"delete_document",
				{ documentIds: Array.from({ length: 21 }, (_, i) => `doc-${i}`) },
			],
		] as const) {
			const result = await session.call(name, args)
			expect(result.isError, `${name} ${JSON.stringify(args)}`).toBe(true)
		}
		expect(session.requests).toHaveLength(0)
	} finally {
		await session.close()
	}
})
