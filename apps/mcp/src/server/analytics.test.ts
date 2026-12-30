import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { PostHog } from "posthog-node"
import { afterEach, expect, it, vi } from "vitest"
import { instrumentPosthogMcp } from "./analytics"
import { register } from "./tools/search-memory"
import { errorResult } from "./tools/types"

const actor = {
	userId: "user-1",
	organizationId: "org-1",
	bearerToken: "fixture",
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("records search_memory's own refusals as fixed codes, without their text or the arguments", async () => {
	const capture = vi
		.spyOn(PostHog.prototype, "captureImmediate")
		.mockResolvedValue(undefined)
	const server = new McpServer({ name: "supermemory", version: "1" })
	instrumentPosthogMcp(
		server,
		{ POSTHOG_API_KEY: "phc_test" } as never,
		actor,
		() => {},
	)
	register({
		server,
		actor,
		resolveNamespace: async (namespace) => namespace ?? "default",
		getClient: () => {
			throw new Error("searched")
		},
		errorResult,
	})
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	try {
		for (const [args, code] of [
			[{ namespace: "books", cursor: "bogus" }, "stale_cursor"],
			[
				{ namespace: "f", namespaces: ["a", "b", "c", "d", "e"] },
				"too_many_spaces",
			],
		] as const) {
			capture.mockClear()
			await client.callTool({
				name: "search_memory",
				arguments: { query: "private question", ...args },
			})
			await vi.waitFor(() => expect(capture).toHaveBeenCalled())
			const event = capture.mock.calls[0]?.[0]
			expect(event?.properties).toMatchObject({
				$mcp_is_error: true,
				$mcp_error_type: code,
			})
			expect(event?.properties).not.toHaveProperty("$mcp_error_message")
			expect(JSON.stringify(event)).not.toContain("private question")
		}
	} finally {
		await client.close()
		await server.close()
	}
})
