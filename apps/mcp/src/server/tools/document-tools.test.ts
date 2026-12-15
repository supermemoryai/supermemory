import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { expect, it, vi } from "vitest"
import { SupermemoryClient } from "../client"
import * as addMemory from "./add-memory"
import * as deleteDocument from "./delete-document"
import { errorResult, type ToolDeps } from "./types"
import * as updateDocument from "./update-document"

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
	for (const tool of [addMemory, updateDocument, deleteDocument])
		tool.register(deps)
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

it("saves under the caller's ID with metadata, and updates by that ID", async () => {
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
		const updated = await session.call("update_document", {
			documentId: "notes/plan.md",
			metadata: { author: "Jane Doe" },
		})
		expect(updated.isError).toBeFalsy()
		const nothing = await session.call("update_document", {
			documentId: "notes/plan.md",
		})
		expect(nothing.isError).toBe(true)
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
			{
				method: "PATCH",
				path: "/ns/notes/document/notes%2Fplan.md",
				body: { metadata: { author: "Jane Doe" } },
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
		const updated = await session.call("update_document", {
			documentId: " book ",
			content: "new",
		})
		expect(saved.isError).toBe(true)
		expect(updated.isError).toBe(true)
		expect(session.requests.map((r) => [r.method, r.path])).toEqual([
			["POST", "/ns/notes/document"],
			["PATCH", "/ns/notes/document/%20book%20"],
		])
		expect(session.requests[0]?.body).toMatchObject({ id: " book " })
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
			[
				"add_memory",
				{ content: "x", id: "note", namespace: "a", containerTag: "b" },
			],
			[
				"update_document",
				{ documentId: "HRFMv35tEKWghDzSSMzsR7 ", content: "x" },
			],
			["add_memory", { content: "x", metadata: { sm_source: "me" } }],
			["update_document", { documentId: "a", metadata: {} }],
			["update_document", { documentId: "a", content: "x", namespaces: ["b"] }],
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
