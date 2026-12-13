/**
 * Unit tests for the Mastra integration
 * Tests processors, wrapper, and factory functions
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest"
import {
	addBody,
	errorResponse,
	jsonResponse,
	profileBody,
	requestJson,
	requestPath,
	searchBody,
	v5Router,
} from "../v5-fetch"
import type { LanguageModelV2Content } from "@ai-sdk/provider"
import { Agent, type AgentConfig } from "@mastra/core/agent"
import { Mastra } from "@mastra/core/mastra"
import { MockMemory } from "@mastra/core/memory"
import {
	RequestContext,
	MASTRA_THREAD_ID_KEY,
} from "@mastra/core/request-context"
import { InMemoryStore } from "@mastra/core/storage"
import { createTool } from "@mastra/core/tools"
import { simulateReadableStream } from "ai"
import {
	SupermemoryInputProcessor,
	SupermemoryOutputProcessor,
	createSupermemoryProcessor,
	createSupermemoryOutputProcessor,
	createSupermemoryProcessors,
	withSupermemory,
} from "../../src/mastra"
import type {
	ProcessInputArgs,
	ProcessOutputResultArgs,
	MessageList,
	MastraDBMessage,
	MastraMessageContentV2,
	Processor,
} from "../../src/mastra"

const TEST_CONFIG = {
	apiKey: "test-api-key",
	baseUrl: "https://api.supermemory.ai",
	namespace: "test-mastra-user",
	id: "test-conversation",
}

interface MockAgentConfig {
	id: string
	name?: string
	model?: string
	customProp?: string
	inputProcessors?: Processor[]
	outputProcessors?: Processor[]
	[key: string]: unknown
}

/**
 * Helper to create MastraMessageContentV2 from text
 */
function createMessageContent(text: string): MastraMessageContentV2 {
	return {
		format: 2,
		parts: [{ type: "text", text }],
	}
}

/**
 * Helper to create a MastraDBMessage
 */
function createMessage(
	role: "user" | "assistant" | "system",
	text: string,
): MastraDBMessage {
	return {
		id: `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
		role,
		content: createMessageContent(text),
		createdAt: new Date(),
	}
}

const createMockMessageList = (): MessageList & {
	calls: { method: string; args: unknown[] }[]
} => {
	const calls: { method: string; args: unknown[] }[] = []
	return {
		calls,
		getPersisted: { input: { db: () => [] } },
		clearSystemMessages: vi.fn(),
		addSystem: vi.fn((content: string, _id?: string) => {
			calls.push({ method: "addSystem", args: [content, _id] })
		}),
		addUser: vi.fn((content: string) => {
			calls.push({ method: "addUser", args: [content] })
		}),
		addAssistant: vi.fn((content: string) => {
			calls.push({ method: "addAssistant", args: [content] })
		}),
	} as unknown as MessageList & { calls: { method: string; args: unknown[] }[] }
}

const createMockProfileResponse = profileBody
const createMockConversationResponse = () => addBody("mem-123")

describe("SupermemoryInputProcessor", () => {
	let originalEnv: string | undefined
	let originalFetch: typeof globalThis.fetch
	let fetchMock: ReturnType<typeof vi.fn>

	beforeEach(() => {
		originalEnv = process.env.SUPERMEMORY_API_KEY
		process.env.SUPERMEMORY_API_KEY = TEST_CONFIG.apiKey
		originalFetch = globalThis.fetch
		fetchMock = vi.fn()
		globalThis.fetch = fetchMock as unknown as typeof fetch
		vi.clearAllMocks()
	})

	afterEach(() => {
		if (originalEnv) {
			process.env.SUPERMEMORY_API_KEY = originalEnv
		} else {
			delete process.env.SUPERMEMORY_API_KEY
		}
		globalThis.fetch = originalFetch
	})

	describe("constructor", () => {
		it("should create processor with required options", () => {
			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})
			expect(processor.id).toBe("supermemory-input")
			expect(processor.name).toBe("Supermemory Memory Injection")
		})

		it("should throw error if API key is not set", () => {
			delete process.env.SUPERMEMORY_API_KEY

			expect(() => {
				new SupermemoryInputProcessor({
					namespace: TEST_CONFIG.namespace,
					id: TEST_CONFIG.id,
				})
			}).toThrow("SUPERMEMORY_API_KEY is not set")
		})

		it("should accept API key via options", () => {
			delete process.env.SUPERMEMORY_API_KEY

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: "custom-key",
			})
			expect(processor.id).toBe("supermemory-input")
		})
	})

	describe("processInput", () => {
		it("should add the profile as a system message and leave the user message untouched", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(
					createMockProfileResponse(
						["User likes TypeScript"],
						["Recent interest in AI"],
					),
				),
			)

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "profile",
			})

			const messageList = createMockMessageList()
			const messages: MastraDBMessage[] = [createMessage("user", "Hello")]

			const args: ProcessInputArgs = {
				messages,
				systemMessages: [],
				messageList,
				abort: vi.fn() as never,
				retryCount: 0,
			}

			const result = (await processor.processInput(args)) as {
				messages: MastraDBMessage[]
				systemMessages: { role: string; content: string }[]
			}

			expect(messageList.addSystem).not.toHaveBeenCalled()
			expect(result.messages[0]?.content.parts).toEqual([
				{ type: "text", text: "Hello" },
			])
			const system = result.systemMessages[0]?.content ?? ""
			expect(system).toContain("TypeScript")
			expect(system).toContain('<supermemory context="user-memories" readonly>')
		})

		it("should use cached memories on second call with same message", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockProfileResponse(["Cached memory"])),
			)

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "profile",
			})

			const messages: MastraDBMessage[] = [createMessage("user", "Hello")]

			const args1: ProcessInputArgs = {
				messages,
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args1)
			expect(fetchMock).toHaveBeenCalledTimes(1)

			const args2: ProcessInputArgs = {
				messages,
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args2)
			expect(fetchMock).toHaveBeenCalledTimes(1)
		})

		it("should refetch memories for different user message", async () => {
			let callCount = 0
			fetchMock.mockImplementation(() => {
				callCount++
				return Promise.resolve(
					jsonResponse(
						createMockProfileResponse([`Memory from call ${callCount}`]),
					),
				)
			})

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "query",
			})

			const args1: ProcessInputArgs = {
				messages: [createMessage("user", "First message")],
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args1)
			expect(fetchMock).toHaveBeenCalledTimes(1)

			const args2: ProcessInputArgs = {
				messages: [createMessage("user", "Different message")],
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args2)
			expect(fetchMock).toHaveBeenCalledTimes(2)
		})

		it("should return messageList in query mode when no user message", async () => {
			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "query",
			})

			const messageList = createMockMessageList()
			const args: ProcessInputArgs = {
				messages: [],
				systemMessages: [],
				messageList,
				abort: vi.fn() as never,
				retryCount: 0,
			}

			const result = await processor.processInput(args)

			expect(result).toBe(messageList)
			expect(fetchMock).not.toHaveBeenCalled()
			expect(messageList.addSystem).not.toHaveBeenCalled()
		})

		it("should handle API errors gracefully", async () => {
			fetchMock.mockImplementation(async () => errorResponse(500))

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "profile",
			})

			const messageList = createMockMessageList()
			const args: ProcessInputArgs = {
				messages: [createMessage("user", "Hello")],
				systemMessages: [],
				messageList,
				abort: vi.fn() as never,
				retryCount: 0,
			}

			const result = await processor.processInput(args)

			expect(result).toBe(messageList)
			expect(messageList.addSystem).not.toHaveBeenCalled()
		})

		it("should use threadId from options", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockProfileResponse(["Memory"])),
			)

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "thread-123",
				apiKey: TEST_CONFIG.apiKey,
				mode: "profile",
			})

			const args: ProcessInputArgs = {
				messages: [createMessage("user", "Hello")],
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args)

			expect(fetchMock).toHaveBeenCalled()
		})

		it("should use threadId from requestContext when not in options", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockProfileResponse(["Memory"])),
			)

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "profile",
			})

			const requestContext = new RequestContext()
			requestContext.set(MASTRA_THREAD_ID_KEY, "ctx-thread-456")

			const args: ProcessInputArgs = {
				messages: [createMessage("user", "Hello")],
				systemMessages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
				requestContext,
			}

			await processor.processInput(args)

			expect(fetchMock).toHaveBeenCalled()
		})

		it("should handle messages with array content parts", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockProfileResponse(["Memory"])),
			)

			const processor = new SupermemoryInputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "query",
			})

			const messages: MastraDBMessage[] = [
				{
					id: "msg-1",
					role: "user",
					content: {
						format: 2,
						parts: [
							{ type: "text", text: "Hello " },
							{ type: "text", text: "World" },
						],
					},
					createdAt: new Date(),
				},
			]

			const messageList = createMockMessageList()
			const args: ProcessInputArgs = {
				messages,
				systemMessages: [],
				messageList,
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processInput(args)

			expect(fetchMock).toHaveBeenCalled()
		})
	})
})

describe("SupermemoryOutputProcessor", () => {
	let originalEnv: string | undefined
	let originalFetch: typeof globalThis.fetch
	let fetchMock: ReturnType<typeof vi.fn>

	beforeEach(() => {
		originalEnv = process.env.SUPERMEMORY_API_KEY
		process.env.SUPERMEMORY_API_KEY = TEST_CONFIG.apiKey
		originalFetch = globalThis.fetch
		fetchMock = vi.fn()
		globalThis.fetch = fetchMock as unknown as typeof fetch
		vi.clearAllMocks()
	})

	afterEach(() => {
		if (originalEnv) {
			process.env.SUPERMEMORY_API_KEY = originalEnv
		} else {
			delete process.env.SUPERMEMORY_API_KEY
		}
		globalThis.fetch = originalFetch
	})

	describe("constructor", () => {
		it("should create processor with required options", () => {
			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})
			expect(processor.id).toBe("supermemory-output")
			expect(processor.name).toBe("Supermemory Conversation Save")
		})
	})

	describe("processOutputResult", () => {
		it("should save conversation when addMemory is always", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const messages: MastraDBMessage[] = [
				createMessage("user", "Hello"),
				createMessage("assistant", "Hi there!"),
			]

			const args: ProcessOutputResultArgs = {
				messages,
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).toHaveBeenCalledTimes(1)
			const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
			expect(requestPath(url)).toBe(`/ns/${TEST_CONFIG.namespace}/document`)
			expect(init.method).toBe("POST")
			expect(new Headers(init.headers).get("authorization")).toBe(
				`Bearer ${TEST_CONFIG.apiKey}`,
			)

			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			expect(callBody.id).toBe("conv-456")
			expect(String(callBody.content).split("\n\n")).toHaveLength(2)
			expect(callBody.dreaming).toBe("instant")
		})

		it("should not save conversation when addMemory is never", async () => {
			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "never",
			})

			const args: ProcessOutputResultArgs = {
				messages: [
					createMessage("user", "Hello"),
					createMessage("assistant", "Hi!"),
				],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).not.toHaveBeenCalled()
		})

		it("should use id from options for conversation save", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "my-custom-id",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const args: ProcessOutputResultArgs = {
				messages: [
					createMessage("user", "Hello"),
					createMessage("assistant", "Hi!"),
				],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).toHaveBeenCalledTimes(1)
			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			expect(callBody.id).toBe("my-custom-id")
		})

		it("should use threadId from requestContext (takes precedence over id)", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "fallback-custom-id",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const requestContext = new RequestContext()
			requestContext.set(MASTRA_THREAD_ID_KEY, "ctx-thread-789")

			const args: ProcessOutputResultArgs = {
				messages: [
					createMessage("user", "Hello"),
					createMessage("assistant", "Hi!"),
				],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
				requestContext,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).toHaveBeenCalledTimes(1)
			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			// RequestContext threadId takes precedence for per-request dynamic IDs
			expect(callBody.id).toBe("ctx-thread-789")
		})

		it("should fall back to id when requestContext has no threadId", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "fallback-custom-id",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const args: ProcessOutputResultArgs = {
				messages: [
					createMessage("user", "Hello"),
					createMessage("assistant", "Hi!"),
				],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).toHaveBeenCalledTimes(1)
			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			// Falls back to id when no RequestContext threadId
			expect(callBody.id).toBe("fallback-custom-id")
		})

		it("should skip system messages when saving", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const messages: MastraDBMessage[] = [
				createMessage("system", "You are a helpful assistant"),
				createMessage("user", "Hello"),
				createMessage("assistant", "Hi there!"),
			]

			const args: ProcessOutputResultArgs = {
				messages,
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			expect(String(callBody.content).split("\n\n")).toHaveLength(2)
			expect(callBody.content).not.toContain("System:")
		})

		it("should handle messages with array content parts", async () => {
			fetchMock.mockImplementation(async () =>
				jsonResponse(createMockConversationResponse()),
			)

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const messages: MastraDBMessage[] = [
				{
					id: "msg-1",
					role: "user",
					content: {
						format: 2,
						parts: [
							{ type: "text", text: "Hello" },
							{ type: "text", text: " World" },
						],
					},
					createdAt: new Date(),
				},
				{
					id: "msg-2",
					role: "assistant",
					content: {
						format: 2,
						parts: [{ type: "text", text: "Hi!" }],
					},
					createdAt: new Date(),
				},
			]

			const args: ProcessOutputResultArgs = {
				messages,
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			const callBody = requestJson(fetchMock.mock.calls[0]?.[1])
			expect(String(callBody.content).split("\n\n")).toHaveLength(2)
		})

		it("should handle save errors gracefully", async () => {
			fetchMock.mockImplementation(async () => errorResponse(500))

			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const args: ProcessOutputResultArgs = {
				messages: [
					createMessage("user", "Hello"),
					createMessage("assistant", "Hi!"),
				],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			// Should not throw
			await expect(processor.processOutputResult(args)).resolves.toBeDefined()
		})

		it("should not save when no messages to save", async () => {
			const processor = new SupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-456",
				apiKey: TEST_CONFIG.apiKey,
				addMemory: "always",
			})

			const args: ProcessOutputResultArgs = {
				messages: [],
				messageList: createMockMessageList(),
				abort: vi.fn() as never,
				retryCount: 0,
			}

			await processor.processOutputResult(args)

			expect(fetchMock).not.toHaveBeenCalled()
		})
	})
})

// Mastra decides which messages reach an output processor, so these run a real Agent.
describe("SupermemoryOutputProcessor in an Agent", () => {
	const memory = { thread: "thread-1", resource: "user-1" }
	let originalFetch: typeof globalThis.fetch
	let fetchMock: ReturnType<typeof vi.fn>

	beforeEach(() => {
		originalFetch = globalThis.fetch
		fetchMock = vi.fn(
			v5Router({
				profile: () => profileBody(["Likes tea"]),
				search: () => searchBody(["Lives in Rome"]),
			}),
		)
		globalThis.fetch = fetchMock as unknown as typeof fetch
	})

	afterEach(() => {
		globalThis.fetch = originalFetch
	})

	const savedContents = () =>
		fetchMock.mock.calls
			.filter(([url]) => requestPath(url).endsWith("/document"))
			.map(([, init]) => requestJson(init as RequestInit).content)

	const text = (value: string): LanguageModelV2Content => ({
		type: "text",
		text: value,
	})
	const toolCall = (toolName: string): LanguageModelV2Content => ({
		type: "tool-call",
		toolCallId: `call-${toolName}`,
		toolName,
		input: "{}",
	})

	const createAgent = (
		steps: LanguageModelV2Content[][],
		config: Partial<AgentConfig> = {},
	) => {
		const nextStep = async () => {
			// Mastra 1.9 repeats a reply that arrives within a few ms of the input.
			await new Promise((resolve) => setTimeout(resolve, 10))
			const content = steps.shift() ?? []
			const isToolCall = content.some((part) => part.type === "tool-call")
			return {
				content,
				finishReason: isToolCall ? "tool-calls" : "stop",
				usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
				warnings: [],
			}
		}
		const model = {
			specificationVersion: "v2",
			provider: "test-provider",
			modelId: "test-model",
			supportedUrls: {},
			doGenerate: nextStep,
			doStream: async () => {
				const { content, ...finish } = await nextStep()
				const chunks = content.flatMap<object>((part) =>
					part.type === "text"
						? [
								{ type: "text-start", id: "1" },
								{ type: "text-delta", id: "1", delta: part.text },
								{ type: "text-end", id: "1" },
							]
						: [part],
				)
				return {
					stream: simulateReadableStream({
						chunks: [...chunks, { type: "finish", ...finish }],
					}),
				}
			},
		} as unknown as AgentConfig["model"]
		const processors = withSupermemory(
			{
				id: "test-agent",
				inputProcessors: config.inputProcessors as Processor[],
			},
			{
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: TEST_CONFIG.apiKey,
				mode: "full",
			},
		) as Partial<AgentConfig>
		return new Agent({
			id: "test-agent",
			name: "Test Agent",
			instructions: "Be brief.",
			model,
			...config,
			...processors,
		})
	}

	it("saves the user message and the reply from generate()", async () => {
		await createAgent([[text("a1")]]).generate("q1")

		expect(savedContents()).toEqual(["User: q1\n\nAssistant: a1"])
	})

	it("saves the user message and the reply from stream()", async () => {
		const output = await createAgent([[text("a1")]]).stream("q1")
		await output.consumeStream()

		expect(savedContents()).toEqual(["User: q1\n\nAssistant: a1"])
	})

	it("saves each turn once with Mastra memory", async () => {
		const agent = createAgent([[text("a1")], [text("a2")], [text("a3")]], {
			memory: new MockMemory(),
		})

		for (const question of ["q1", "q2", "q3"]) {
			await agent.generate(question, { memory })
		}

		expect(savedContents()).toEqual([
			"User: q1\n\nAssistant: a1",
			"User: q2\n\nAssistant: a2",
			"User: q3\n\nAssistant: a3",
		])
	})

	it.each([
		["full history", ["q1", "a1", "q2"], "User: q2"],
		["trimmed history", ["a1", "q2"], "User: q2"],
		["two user messages", ["q1", "q2"], "User: q1\n\nUser: q2"],
	])("saves only the new turn when the caller sends %s", async (_, history, saved) => {
		await createAgent([[text("reply")]]).generate(
			history.map((content) =>
				content.startsWith("q")
					? { role: "user" as const, content }
					: { role: "assistant" as const, content },
			),
		)

		expect(savedContents()).toEqual([`${saved}\n\nAssistant: reply`])
	})

	it("saves one turn when a tool runs", async () => {
		const weather = createTool({
			id: "weather",
			description: "Weather",
			execute: async () => ({ temperature: 20 }),
		})
		const agent = createAgent([[toolCall("weather")], [text("20 degrees")]], {
			tools: { weather },
		})

		await agent.generate("Weather in Rome?")

		expect(savedContents()).toEqual([
			"User: Weather in Rome?\n\nAssistant: 20 degrees",
		])
	})

	it("saves the user message after a tool approval", async () => {
		const pay = createTool({
			id: "pay",
			description: "Pay",
			requireApproval: true,
			execute: async () => ({ ok: true }),
		})
		const agent = createAgent([[toolCall("pay")], [text("Paid")]], {
			memory: new MockMemory(),
			tools: { pay },
		})
		new Mastra({
			agents: { agent },
			storage: new InMemoryStore(),
			logger: false,
		})

		const pending = await agent.stream("Pay the invoice", { memory })
		await pending.consumeStream()
		const approved = await agent.approveToolCall({ runId: pending.runId })
		await approved.consumeStream()

		expect(savedContents()).toEqual([
			"User: Pay the invoice\n\nAssistant: Paid",
		])
	})

	it("saves each side of a client tool call once", async () => {
		const pick = createTool({ id: "pick", description: "Pick" })
		const agent = createAgent([[toolCall("pick")], [text("Blue")]], {
			memory: new MockMemory(),
		})

		await agent.generate("Pick a color", { memory, clientTools: { pick } })
		await agent.generate(
			[
				{
					role: "tool",
					content: [
						{
							type: "tool-result",
							toolCallId: "call-pick",
							toolName: "pick",
							output: { type: "text", value: "blue" },
						},
					],
				},
			],
			{ memory, clientTools: { pick } },
		)

		expect(savedContents()).toEqual(["User: Pick a color", "Assistant: Blue"])
	})

	it("saves the text as edited by other processors", async () => {
		const agent = createAgent([[text("a1")]], {
			inputProcessors: [
				{
					id: "edit",
					processInput: async ({ messages }) =>
						messages.map((message) => ({
							...message,
							content: {
								...message.content,
								parts: [{ type: "text" as const, text: "edited" }],
							},
						})),
				},
			],
		})

		await agent.generate("original")

		expect(savedContents()).toEqual(["User: edited\n\nAssistant: a1"])
	})

	it("does not save messages passed as context", async () => {
		await createAgent([[text("a1")]]).generate("q1", {
			context: [{ role: "user", content: "Retrieved page" }],
		})

		expect(savedContents()).toEqual(["User: q1\n\nAssistant: a1"])
	})
})

describe("Factory functions", () => {
	let originalEnv: string | undefined

	beforeEach(() => {
		originalEnv = process.env.SUPERMEMORY_API_KEY
		process.env.SUPERMEMORY_API_KEY = TEST_CONFIG.apiKey
	})

	afterEach(() => {
		if (originalEnv) {
			process.env.SUPERMEMORY_API_KEY = originalEnv
		} else {
			delete process.env.SUPERMEMORY_API_KEY
		}
	})

	describe("createSupermemoryProcessor", () => {
		it("should create input processor", () => {
			const processor = createSupermemoryProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})
			expect(processor).toBeInstanceOf(SupermemoryInputProcessor)
			expect(processor.id).toBe("supermemory-input")
		})

		it("should pass options to processor", () => {
			const processor = createSupermemoryProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: "custom-key",
				mode: "full",
			})
			expect(processor).toBeInstanceOf(SupermemoryInputProcessor)
		})
	})

	describe("createSupermemoryOutputProcessor", () => {
		it("should create output processor", () => {
			const processor = createSupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})
			expect(processor).toBeInstanceOf(SupermemoryOutputProcessor)
			expect(processor.id).toBe("supermemory-output")
		})

		it("should pass options to processor", () => {
			const processor = createSupermemoryOutputProcessor({
				namespace: TEST_CONFIG.namespace,
				id: "conv-123",
				apiKey: "custom-key",
				addMemory: "always",
			})
			expect(processor).toBeInstanceOf(SupermemoryOutputProcessor)
		})
	})

	describe("createSupermemoryProcessors", () => {
		it("should create both input and output processors", () => {
			const { input, output } = createSupermemoryProcessors({
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})
			expect(input).toBeInstanceOf(SupermemoryInputProcessor)
			expect(output).toBeInstanceOf(SupermemoryOutputProcessor)
		})

		it("should share options between processors", () => {
			const { input, output } = createSupermemoryProcessors({
				namespace: TEST_CONFIG.namespace,
				id: "conv-123",
				apiKey: "custom-key",
				mode: "full",
				addMemory: "always",
			})
			expect(input.id).toBe("supermemory-input")
			expect(output.id).toBe("supermemory-output")
		})
	})
})

describe("withSupermemory", () => {
	let originalEnv: string | undefined

	beforeEach(() => {
		originalEnv = process.env.SUPERMEMORY_API_KEY
		process.env.SUPERMEMORY_API_KEY = TEST_CONFIG.apiKey
	})

	afterEach(() => {
		if (originalEnv) {
			process.env.SUPERMEMORY_API_KEY = originalEnv
		} else {
			delete process.env.SUPERMEMORY_API_KEY
		}
	})

	describe("API key validation", () => {
		it("should throw error if API key is not set", () => {
			delete process.env.SUPERMEMORY_API_KEY

			const config: MockAgentConfig = { id: "test-agent", name: "Test Agent" }

			expect(() => {
				withSupermemory(config, {
					namespace: TEST_CONFIG.namespace,
					id: TEST_CONFIG.id,
				})
			}).toThrow("SUPERMEMORY_API_KEY is not set")
		})

		it("should accept API key via options", () => {
			delete process.env.SUPERMEMORY_API_KEY

			const config: MockAgentConfig = { id: "test-agent", name: "Test Agent" }
			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
				apiKey: "custom-key",
			})

			expect(enhanced).toBeDefined()
			expect(enhanced.inputProcessors).toHaveLength(1)
		})
	})

	describe("processor injection", () => {
		it("should inject input and output processors", () => {
			const config: MockAgentConfig = { id: "test-agent", name: "Test Agent" }
			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})

			expect(enhanced.inputProcessors).toHaveLength(1)
			expect(enhanced.outputProcessors).toHaveLength(1)
			expect(enhanced.inputProcessors?.[0]?.id).toBe("supermemory-input")
			expect(enhanced.outputProcessors?.[0]?.id).toBe("supermemory-output")
		})

		it("should preserve original config properties", () => {
			const config: MockAgentConfig = {
				id: "test-agent",
				name: "Test Agent",
				model: "gpt-4",
				customProp: "value",
			}
			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})

			expect(enhanced.id).toBe("test-agent")
			expect(enhanced.name).toBe("Test Agent")
			expect(enhanced.model).toBe("gpt-4")
			expect(enhanced.customProp).toBe("value")
		})

		it("should prepend input processor to existing processors", () => {
			const existingInputProcessor: Processor = {
				id: "existing-input",
				name: "Existing Input",
			}
			const config: MockAgentConfig = {
				id: "test-agent",
				name: "Test Agent",
				inputProcessors: [existingInputProcessor],
			}

			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})

			expect(enhanced.inputProcessors).toHaveLength(2)
			expect(enhanced.inputProcessors?.[0]?.id).toBe("supermemory-input")
			expect(enhanced.inputProcessors?.[1]?.id).toBe("existing-input")
		})

		it("should append output processor to existing processors", () => {
			const existingOutputProcessor: Processor = {
				id: "existing-output",
				name: "Existing Output",
			}
			const config: MockAgentConfig = {
				id: "test-agent",
				name: "Test Agent",
				outputProcessors: [existingOutputProcessor],
			}

			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})

			expect(enhanced.outputProcessors).toHaveLength(2)
			expect(enhanced.outputProcessors?.[0]?.id).toBe("existing-output")
			expect(enhanced.outputProcessors?.[1]?.id).toBe("supermemory-output")
		})

		it("should handle configs with both existing input and output processors", () => {
			const existingInput: Processor = { id: "existing-input" }
			const existingOutput: Processor = { id: "existing-output" }
			const config: MockAgentConfig = {
				id: "test-agent",
				name: "Test Agent",
				inputProcessors: [existingInput],
				outputProcessors: [existingOutput],
			}

			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: TEST_CONFIG.id,
			})

			expect(enhanced.inputProcessors).toHaveLength(2)
			expect(enhanced.outputProcessors).toHaveLength(2)
			expect(enhanced.inputProcessors?.[0]?.id).toBe("supermemory-input")
			expect(enhanced.inputProcessors?.[1]?.id).toBe("existing-input")
			expect(enhanced.outputProcessors?.[0]?.id).toBe("existing-output")
			expect(enhanced.outputProcessors?.[1]?.id).toBe("supermemory-output")
		})
	})

	describe("options passthrough", () => {
		it("should pass options to processors", () => {
			const config: MockAgentConfig = { id: "test-agent", name: "Test Agent" }
			const enhanced = withSupermemory(config, {
				namespace: TEST_CONFIG.namespace,
				id: "conv-123",
				mode: "full",
				addMemory: "always",
				verbose: true,
			})

			expect(enhanced.inputProcessors).toHaveLength(1)
			expect(enhanced.outputProcessors).toHaveLength(1)
		})
	})
})
