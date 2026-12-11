/**
 * Per-user scoping for agents shared across users (Mastra and VoltAgent).
 *
 * The integration tests run real Mastra and VoltAgent agents with a mock model, so the user
 * and conversation IDs reach the processors and hooks the way they do in an application.
 */

import { Agent as MastraAgent } from "@mastra/core/agent"
import {
	MASTRA_RESOURCE_ID_KEY,
	MASTRA_THREAD_ID_KEY,
	RequestContext,
} from "@mastra/core/request-context"
import { Agent as VoltAgent } from "@voltagent/core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { withSupermemory as withMastraMemory } from "../src/mastra"
import {
	resolveRequestNamespace,
	scopedConversationKey,
	userNamespace,
} from "../src/shared"
import { withSupermemory as withVoltAgentMemory } from "../src/voltagent"
import {
	addBody,
	jsonResponse,
	profileBody,
	requestJson,
	requestPath,
	searchBody,
} from "./v5-fetch"

const NAMESPACE_PATTERN = /^[A-Za-z0-9_:-]{1,100}$/

describe("userNamespace", () => {
	it("keeps IDs that are already valid namespaces", async () => {
		for (const id of ["alice", "user-123", "org:acme:user:john", "A_b-C:9"]) {
			expect(await userNamespace(id)).toBe(id)
		}
		expect(await userNamespace("a".repeat(100))).toBe("a".repeat(100))
	})

	it("trims surrounding whitespace", async () => {
		expect(await userNamespace("  alice  ")).toBe("alice")
	})

	// Expected values come from the LiveKit plugin's to_identifier (Python), so one user maps
	// to the same namespace in every integration.
	it("maps other IDs exactly like the LiveKit plugin", async () => {
		const expected: [string, string][] = [
			["alice@example.com", "alice_example_com_ff8d9819"],
			["+1 (415) 555-0100", "1_415_555-0100_d0ac4fa5"],
			["sip:bob@pbx.example.com", "sip:bob_pbx_example_com_e72082ba"],
			["__under__", "under_94fe1085"],
			["émile", "mile_a56b363c"],
			["名前", "id_7ec26292"],
			["!!!", "id_e84c538e"],
			["a".repeat(101), `${"a".repeat(91)}_9d079339`],
		]
		for (const [id, namespace] of expected) {
			expect(await userNamespace(id)).toBe(namespace)
		}
	})

	it("always returns a valid namespace", async () => {
		const ids = [
			"alice@example.com",
			"x@".repeat(80),
			"é".repeat(150),
			"😀",
			"tab\tinside",
			`${"b".repeat(99)}@`,
		]
		for (const id of ids) {
			expect(await userNamespace(id)).toMatch(NAMESPACE_PATTERN)
		}
	})

	it("gives different IDs different namespaces", async () => {
		const ids = ["a@b", "a_b", "a b", "a.b", "a+b", "a#b", "名前", "名字"]
		const namespaces = await Promise.all(ids.map(userNamespace))
		expect(new Set(namespaces).size).toBe(ids.length)
	})

	it("rejects an empty ID", async () => {
		await expect(userNamespace("")).rejects.toThrow("user ID is empty")
		await expect(userNamespace("   ")).rejects.toThrow("user ID is empty")
	})
})

describe("resolveRequestNamespace", () => {
	it("uses the requesting user's namespace", async () => {
		expect(
			await resolveRequestNamespace({ namespace: "app", userId: "alice" }),
		).toBe("alice")
	})

	it("falls back to the configured namespace when no user is named", async () => {
		for (const userId of [undefined, null, "", "   ", 42, {}]) {
			expect(await resolveRequestNamespace({ namespace: "app", userId })).toBe(
				"app",
			)
		}
	})

	it("keeps a shared namespace for every user", async () => {
		expect(
			await resolveRequestNamespace({
				namespace: "team-acme",
				sharedNamespace: true,
				userId: "alice",
			}),
		).toBe("team-acme")
	})

	it("keys conversations by namespace", () => {
		expect(scopedConversationKey("alice", "conv")).not.toBe(
			scopedConversationKey("bob", "conv"),
		)
		expect(scopedConversationKey("a", "b:c")).not.toBe(
			scopedConversationKey("a:b", "c"),
		)
	})
})

/** A fake Supermemory API whose answers name the namespace they were asked about. */
const createApi = () => {
	const calls: {
		namespace: string
		route: string
		body: Record<string, unknown>
	}[] = []
	const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
		const match = requestPath(input).match(/\/ns\/([^/]+)\/(\w+)$/)
		if (!match) return jsonResponse({ error: "unexpected path" }, 404)
		const namespace = decodeURIComponent(match[1] as string)
		const route = match[2] as string
		calls.push({ namespace, route, body: requestJson(init) })
		if (route === "profile") {
			return jsonResponse(profileBody([`Profile fact for ${namespace}`]))
		}
		if (route === "search") {
			return jsonResponse(searchBody([`Search fact for ${namespace}`]))
		}
		return jsonResponse(addBody())
	})
	return {
		fetchMock,
		/** Takes the calls made so far, as `route namespace`, oldest first. */
		take: () =>
			calls.splice(0).map((call) => `${call.route} ${call.namespace}`),
		/** Takes the calls made so far, with their request bodies. */
		takeCalls: () => calls.splice(0),
	}
}

/** A mock model that records the prompt it is given. */
const createModel = () => {
	const prompts: string[] = []
	const model = {
		specificationVersion: "v2" as const,
		provider: "mock",
		modelId: "mock-model",
		supportedUrls: {},
		doGenerate: async (options: { prompt: unknown }) => {
			prompts.push(JSON.stringify(options.prompt))
			return {
				content: [{ type: "text" as const, text: "Sure." }],
				finishReason: "stop" as const,
				usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
				warnings: [],
			}
		},
		doStream: async () => {
			throw new Error("streaming is not used in these tests")
		},
	}
	return { model, prompts }
}

const asUser = (resourceId: string, threadId?: string): RequestContext => {
	const requestContext = new RequestContext()
	requestContext.set(MASTRA_RESOURCE_ID_KEY, resourceId)
	if (threadId) requestContext.set(MASTRA_THREAD_ID_KEY, threadId)
	return requestContext
}

describe("Mastra agent shared across users", () => {
	let api: ReturnType<typeof createApi>

	beforeEach(() => {
		api = createApi()
		vi.stubGlobal("fetch", api.fetchMock)
	})
	afterEach(() => vi.unstubAllGlobals())

	const createAgent = (
		options: { sharedNamespace?: boolean; mode?: "profile" | "full" } = {},
	) => {
		const { model, prompts } = createModel()
		const agent = new MastraAgent(
			withMastraMemory(
				{
					id: "support",
					name: "support",
					instructions: "You are a support agent.",
					model,
				},
				{
					apiKey: "sm_test_key",
					namespace: "support-app",
					id: "support-conversation",
					...options,
				},
			),
		)
		return { agent, prompts }
	}

	it("recalls and saves in the requesting user's namespace", async () => {
		const { agent, prompts } = createAgent()

		await agent.generate("What's my plan?", {
			requestContext: asUser("alice"),
		})
		expect(api.take()).toEqual(["profile alice", "document alice"])
		expect(prompts[0]).toContain("Profile fact for alice")

		await agent.generate("What's my plan?", { requestContext: asUser("bob") })
		expect(api.take()).toEqual(["profile bob", "document bob"])
		expect(prompts[1]).toContain("Profile fact for bob")
		expect(prompts[1]).not.toContain("alice")
	})

	it("searches in the requesting user's namespace in full mode", async () => {
		const { agent, prompts } = createAgent({ mode: "full" })

		await agent.generate("What's my plan?", { requestContext: asUser("bob") })

		expect(api.take().sort()).toEqual([
			"document bob",
			"profile bob",
			"search bob",
		])
		expect(prompts[0]).toContain("Search fact for bob")
	})

	it("reads the user and thread from memory options", async () => {
		const { agent } = createAgent()

		await agent.generate("Hi", {
			memory: { resource: "carol", thread: "carol-thread" },
		})

		const calls = api.takeCalls()
		expect(calls.map((call) => `${call.route} ${call.namespace}`)).toEqual([
			"profile carol",
			"document carol",
		])
		expect(calls[1]?.body.id).toBe("carol-thread")
	})

	it("prefers the RequestContext user over memory options", async () => {
		const { agent } = createAgent()

		await agent.generate("Hi", {
			requestContext: asUser("alice"),
			memory: { resource: "carol", thread: "carol-thread" },
		})

		expect(api.take()).toEqual(["profile alice", "document alice"])
	})

	it("maps user IDs that are not valid namespaces", async () => {
		const { agent } = createAgent()

		await agent.generate("Hi", {
			requestContext: asUser("alice@example.com"),
		})

		expect(api.take()).toEqual([
			"profile alice_example_com_ff8d9819",
			"document alice_example_com_ff8d9819",
		])
	})

	it("uses the configured namespace when no user is named", async () => {
		const { agent } = createAgent()

		await agent.generate("Hi")

		const calls = api.takeCalls()
		expect(calls.map((call) => `${call.route} ${call.namespace}`)).toEqual([
			"profile support-app",
			"document support-app",
		])
		expect(calls[1]?.body.id).toBe("support-conversation")
	})

	it("keeps a shared namespace for every user", async () => {
		const { agent } = createAgent({ sharedNamespace: true })

		await agent.generate("Hi", { requestContext: asUser("alice", "thread-a") })
		await agent.generate("Hi", { requestContext: asUser("bob", "thread-b") })

		expect(api.take()).toEqual([
			"profile support-app",
			"document support-app",
			"profile support-app",
			"document support-app",
		])
	})

	it("never reuses one user's frozen profile for another in the same thread", async () => {
		const { agent, prompts } = createAgent()

		await agent.generate("Hi", { requestContext: asUser("alice", "thread-1") })
		await agent.generate("Hi", { requestContext: asUser("bob", "thread-1") })

		expect(prompts[0]).toContain("Profile fact for alice")
		expect(prompts[1]).toContain("Profile fact for bob")
		expect(prompts[1]).not.toContain("alice")
	})
})

describe("VoltAgent agent shared across users", () => {
	let api: ReturnType<typeof createApi>

	beforeEach(() => {
		api = createApi()
		vi.stubGlobal("fetch", api.fetchMock)
	})
	afterEach(() => vi.unstubAllGlobals())

	const createAgent = (
		options: { sharedNamespace?: boolean; mode?: "profile" | "full" } = {},
	) => {
		const { model, prompts } = createModel()
		const agent = new VoltAgent(
			withVoltAgentMemory({
				agentConfig: {
					name: "support",
					instructions: "You are a support agent.",
					model,
				},
				apiKey: "sm_test_key",
				namespace: "support-app",
				id: "support-conversation",
				...options,
			}),
		)
		return { agent, prompts }
	}

	it("recalls and saves in the requesting user's namespace", async () => {
		const { agent, prompts } = createAgent()

		await agent.generateText("What's my plan?", { userId: "alice" })
		expect(api.take()).toEqual(["profile alice", "document alice"])
		expect(prompts[0]).toContain("Profile fact for alice")

		await agent.generateText("What's my plan?", { userId: "bob" })
		expect(api.take()).toEqual(["profile bob", "document bob"])
		expect(prompts[1]).toContain("Profile fact for bob")
		expect(prompts[1]).not.toContain("alice")
	})

	it("searches in the requesting user's namespace in full mode", async () => {
		const { agent, prompts } = createAgent({ mode: "full" })

		await agent.generateText("What's my plan?", { userId: "bob" })

		expect(api.take().sort()).toEqual([
			"document bob",
			"profile bob",
			"search bob",
		])
		expect(prompts[0]).toContain("Search fact for bob")
	})

	it("reads the user from memory options", async () => {
		const { agent } = createAgent()

		await agent.generateText("Hi", { memory: { userId: "dan" } })

		expect(api.take()).toEqual(["profile dan", "document dan"])
	})

	it("maps user IDs that are not valid namespaces", async () => {
		const { agent } = createAgent()

		await agent.generateText("Hi", { userId: "alice@example.com" })

		expect(api.take()).toEqual([
			"profile alice_example_com_ff8d9819",
			"document alice_example_com_ff8d9819",
		])
	})

	it("uses the configured namespace when no user is named", async () => {
		const { agent } = createAgent()

		await agent.generateText("Hi")

		const calls = api.takeCalls()
		expect(calls.map((call) => `${call.route} ${call.namespace}`)).toEqual([
			"profile support-app",
			"document support-app",
		])
		expect(calls[1]?.body.id).toBe("support-conversation")
	})

	it("keeps a shared namespace for every user", async () => {
		const { agent } = createAgent({ sharedNamespace: true })

		await agent.generateText("Hi", { userId: "alice", conversationId: "c-a" })
		await agent.generateText("Hi", { userId: "bob", conversationId: "c-b" })

		expect(api.take()).toEqual([
			"profile support-app",
			"document support-app",
			"profile support-app",
			"document support-app",
		])
	})

	it("never reuses one user's frozen profile for another in the same conversation", async () => {
		const { agent, prompts } = createAgent()

		await agent.generateText("Hi", { userId: "alice", conversationId: "c-1" })
		await agent.generateText("Hi", { userId: "bob", conversationId: "c-1" })

		expect(prompts[0]).toContain("Profile fact for alice")
		expect(prompts[1]).toContain("Profile fact for bob")
		expect(prompts[1]).not.toContain("alice")
	})
})
