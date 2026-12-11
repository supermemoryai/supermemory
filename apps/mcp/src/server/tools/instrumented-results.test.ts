import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import { instrumentPosthogMcp } from "../analytics"
import { SupermemoryClient } from "../client"
import * as getDocument from "./get-document"
import * as listNamespaces from "./list-namespaces"
import {
	errorResult,
	jsonByteLength,
	MAX_RESULT_CHARS,
	MAX_STRUCTURED_BYTES,
} from "./types"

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
				namespaces: [],
				pagination: { currentPage: 1, limit: 50, totalItems: 0, totalPages: 0 },
			})
		}
		return Response.json({
			id: "doc-1",
			title: "Long document",
			type: "text",
			summary: null,
			content: "\u0001".repeat(450_001),
			url: null,
			metadata: {},
			system: {
				status: "done",
				createdAt: "2026-12-01",
				updatedAt: "2026-12-01",
			},
		})
	})
	const tags = [119_300, 119_800]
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
		getSession: async () => ({
			user: { id: "user-1" },
			accessType: "full",
			scope: {
				type: "scoped",
				permission: "write",
				tag: "q".repeat(tags.shift() ?? 0),
			},
		}),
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
		for (const [name, args, isError] of [
			["list_spaces", {}, false],
			["list_spaces", {}, true],
			["get_document", { documentId: "doc-1" }, false],
			["get_document", { documentId: "doc-1", offset: 0 }, false],
		] as const) {
			const result = await client.callTool({ name, arguments: args })
			const blocks = result.content as { text: string }[]
			expect(
				blocks.some((block) => block.text.includes("conversation_id")),
			).toBe(true)
			expect(result.isError === true).toBe(isError)
			expect(JSON.stringify(result).length).toBeLessThanOrEqual(
				MAX_RESULT_CHARS,
			)
			expect(jsonByteLength(result.structuredContent)).toBeLessThanOrEqual(
				MAX_STRUCTURED_BYTES,
			)
		}
	} finally {
		await client.close()
		await Promise.allSettled(pending)
	}
})
