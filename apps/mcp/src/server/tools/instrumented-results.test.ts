import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { instrumentPosthogMcp } from "../analytics"
import { SupermemoryClient } from "../client"
import * as getDocument from "./get-document"
import * as listNamespaces from "./list-namespaces"
import { errorResult, MAX_RESULT_CHARS } from "./types"

const baseUrl = "http://api.example.test"

afterEach(() => {
	vi.restoreAllMocks()
})

it("keeps results under the cap after analytics adds its conversation block", async () => {
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = new URL(new Request(input, init).url)
		if (url.host !== "api.example.test") return Response.json({})
		if (url.pathname === "/ns") {
			return Response.json({
				namespaces: Array.from({ length: 100 }, (_, i) => ({
					id: `id-${i}`,
					namespace: `space-${i}`,
					description: "d".repeat(1_039),
					documentCount: 0,
					memoryCount: 0,
					system: { createdAt: "2026-12-01", updatedAt: "2026-12-01" },
				})),
				pagination: {
					currentPage: 1,
					limit: 100,
					totalItems: 100,
					totalPages: 1,
				},
			})
		}
		const controls = url.pathname.endsWith("/doc-1") ? 2_860 : 2_930
		return Response.json({
			id: "doc-1",
			title: "Long document",
			type: "text",
			summary: null,
			content: `${"\u0001".repeat(controls)}${'"'.repeat(21_140)}`,
			url: null,
			metadata: {},
			system: {
				status: "done",
				createdAt: "2026-12-01",
				updatedAt: "2026-12-01",
			},
		})
	})
	const pending: Promise<unknown>[] = []
	const server = new McpServer({ name: "supermemory", version: "1" })
	instrumentPosthogMcp(
		server,
		{
			POSTHOG_API_KEY: "phc_test",
			POSTHOG_HOST: "http://posthog.test",
		} as never,
		{ userId: "user-1", organizationId: "org-1", bearerToken: "fixture" },
		(promise) => void pending.push(promise),
	)
	const deps = {
		server,
		getClient: (ns?: string) => new SupermemoryClient("fixture", ns, baseUrl),
		resolveNamespace: async (ns?: string) => ns ?? "test-space",
		getSession: async () => {
			throw new Error("no session")
		},
		errorResult,
	}
	listNamespaces.register(deps as never)
	getDocument.register(deps as never)
	const client = new Client({ name: "claude-code", version: "2.1.0" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	try {
		for (const [name, args] of [
			["list_spaces", {}],
			["get_document", { documentId: "doc-1" }],
			["get_document", { documentId: "doc-1", offset: 0 }],
			["get_document", { documentId: "doc-2", offset: 0 }],
		] as const) {
			const result = await client.callTool({ name, arguments: args })
			const blocks = result.content as { text: string }[]
			expect(
				blocks.some((block) => block.text.includes("conversation_id")),
			).toBe(true)
			expect(result.isError === true).toBe(
				JSON.stringify(args).includes("doc-2"),
			)
			expect(JSON.stringify(result).length).toBeLessThanOrEqual(
				MAX_RESULT_CHARS,
			)
		}
	} finally {
		await client.close()
		await Promise.allSettled(pending)
	}
})
