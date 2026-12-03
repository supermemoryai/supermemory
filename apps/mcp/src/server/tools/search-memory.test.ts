import { describe, expect, it, vi } from "vitest"
import type { z } from "zod"
import { SupermemoryClient } from "../client"
import { searchMemoryOutputSchema } from "./output-schemas"
import * as searchMemory from "./search-memory"
import { errorResult, type ToolDeps } from "./types"

type RegisteredTool = {
	config: { inputSchema: z.ZodTypeAny; outputSchema: z.ZodTypeAny }
	cb: (
		args: Record<string, unknown>,
		context: unknown,
	) => Promise<{
		content: Array<{ type: string; text: string }>
		structuredContent?: Record<string, unknown>
		isError?: boolean
	}>
}

function createFakeToolDeps(searchMock: ReturnType<typeof vi.fn>) {
	const tools = new Map<string, RegisteredTool>()
	const client = {
		search: searchMock,
	}
	const deps = {
		server: {
			registerTool: (name: string, config: unknown, cb: unknown) => {
				tools.set(name, { config, cb } as RegisteredTool)
			},
		},
		getClient: vi.fn(() => client),
		resolveNamespace: vi.fn(async (explicit?: string) => explicit ?? "default"),
		setActiveNamespace: vi.fn(async () => {}),
		errorResult,
	} as unknown as ToolDeps
	return { deps, tools, client }
}

describe("search_memory tool", () => {
	it("preserves exact baseline behavior and 1-arg client.search call when includeHistory is omitted or false", async () => {
		const searchMock = vi.fn().mockResolvedValue({
			results: [
				{
					id: "mem_1",
					memory: "User prefers dark mode",
					similarity: 0.91,
					documentId: "doc_1",
				},
			],
			total: 1,
			timing: 12,
		})
		const { deps, tools } = createFakeToolDeps(searchMock)
		searchMemory.register(deps)

		const tool = tools.get("search_memory")
		if (!tool) throw new Error("search_memory not registered")

		const parsed = tool.config.inputSchema.parse({ query: "theme" }) as {
			includeHistory: boolean
		}
		expect(parsed.includeHistory).toBe(false)

		const res = await tool.cb({ query: "theme", includeHistory: false }, {})
		expect(searchMock).toHaveBeenCalledTimes(1)
		expect(searchMock).toHaveBeenCalledWith("theme")
		expect(res.content[0]?.text).toBe(
			"## Matching memories\n- mem_1 [91%] User prefers dark mode (document: doc_1)",
		)
		expect(res.structuredContent).toMatchObject({
			query: "theme",
			namespace: "default",
			results: [
				{
					id: "mem_1",
					text: "User prefers dark mode",
					similarity: 0.91,
					documentId: "doc_1",
				},
			],
			total: 1,
			timing: 12,
		})
		expect(res.structuredContent?.historySummary).toBeUndefined()
		expect(() =>
			searchMemoryOutputSchema.parse(res.structuredContent),
		).not.toThrow()
	})

	it("default SupermemoryClient.search passes threshold 0.6 and include: { documents: true } without related/forgotten", async () => {
		const sdkSearchMock = vi.fn().mockResolvedValue({
			searchTime: 10,
			results: [
				{
					id: "mem_1",
					memory: "User prefers dark mode",
					similarity: 0.91,
					isLatest: true,
					isInference: false,
					metadata: {},
					system: { updatedAt: "2025-01-01T00:00:00Z" },
					included: {
						document: {
							id: "doc_1",
							title: null,
							type: null,
							metadata: {},
							summary: null,
							system: {
								createdAt: "2025-01-01T00:00:00Z",
								updatedAt: "2025-01-01T00:00:00Z",
							},
						},
					},
				},
			],
		})

		const smClient = new SupermemoryClient("test-key", "test-ns")
		;(
			smClient as unknown as {
				client: { search: typeof sdkSearchMock }
			}
		).client = { search: sdkSearchMock }

		await smClient.search("theme")
		expect(sdkSearchMock).toHaveBeenCalledTimes(1)
		expect(sdkSearchMock).toHaveBeenCalledWith("test-ns", {
			query: "theme",
			limit: 10,
			searchMode: "memories",
			threshold: 0.6,
			include: { documents: true },
		})
	})

	it("passes include: { documents: true, related: true, forgotten: true } on a single SDK call and renders folded chains when includeHistory is true", async () => {
		const sdkSearchMock = vi.fn().mockResolvedValue({
			searchTime: 25,
			results: [
				{
					id: "m3",
					memory: "Rolled auth sessions back to Postgres due to eviction bugs",
					similarity: 0.94,
					isLatest: true,
					isInference: false,
					metadata: { sessionDate: "2025-05-18" },
					system: {
						createdAt: "2025-05-18T10:00:00Z",
						updatedAt: "2025-05-18T10:00:00Z",
					},
					included: {
						document: {
							id: "doc_3",
							title: "Auth Postmortem",
							type: "text",
							metadata: { sessionDate: "2025-05-18" },
							summary: null,
							system: {
								createdAt: "2025-05-18T10:00:00Z",
								updatedAt: "2025-05-18T10:00:00Z",
							},
						},
						related: {
							parents: [
								{
									id: "m1",
									relation: "updates",
									version: 1,
									memory: "Team chose Postgres for auth sessions",
									metadata: { sessionDate: "2025-01-12" },
									system: { updatedAt: "2025-01-12T10:00:00Z" },
								},
								{
									id: "m2",
									relation: "updates",
									version: 2,
									memory: "Switched auth sessions to Redis for speed",
									metadata: { sessionDate: "2025-03-04" },
									system: { updatedAt: "2025-03-04T10:00:00Z" },
								},
							],
							children: [],
							siblings: [
								{
									id: "m4",
									relation: "extends",
									memory: "Redis OOM evicted active sessions under load",
									metadata: { sessionDate: "2025-05-17" },
									system: { updatedAt: "2025-05-17T10:00:00Z" },
								},
							],
						},
					},
				},
			],
		})

		const smClient = new SupermemoryClient("test-key", "test-ns")
		;(
			smClient as unknown as {
				client: { search: typeof sdkSearchMock }
			}
		).client = { search: sdkSearchMock }

		const tools = new Map<string, RegisteredTool>()
		const deps = {
			server: {
				registerTool: (name: string, config: unknown, cb: unknown) => {
					tools.set(name, { config, cb } as RegisteredTool)
				},
			},
			getClient: vi.fn(() => smClient),
			resolveNamespace: vi.fn(async () => "test-ns"),
			setActiveNamespace: vi.fn(async () => {}),
			errorResult,
		} as unknown as ToolDeps

		searchMemory.register(deps)
		const tool = tools.get("search_memory")
		if (!tool) throw new Error("search_memory not registered")

		const res = await tool.cb(
			{ query: "auth sessions", includeHistory: true },
			{},
		)

		expect(sdkSearchMock).toHaveBeenCalledTimes(1)
		expect(sdkSearchMock).toHaveBeenCalledWith("test-ns", {
			query: "auth sessions",
			limit: 10,
			searchMode: "memories",
			threshold: 0.3,
			include: { documents: true, related: true, forgotten: true },
		})

		const text = res.content[0]?.text ?? ""
		expect(text).toContain("## Matching memories")
		expect(text).toContain(
			"[2025-01-12 | SUPERSEDED] Team chose Postgres for auth sessions",
		)
		expect(text).toContain(
			"-> [2025-03-04 | SUPERSEDED] Switched auth sessions to Redis for speed",
		)
		expect(text).toContain(
			"-> [2025-05-18 | CURRENT] Rolled auth sessions back to Postgres due to eviction bugs",
		)
		expect(text).toContain(
			"+ [2025-05-17 | EXTENDS] Redis OOM evicted active sessions under load",
		)
		expect(text).toContain("2 superseded version(s) shown")

		expect(res.structuredContent?.historySummary).toEqual({
			supersededCount: 2,
			hitResultCap: false,
		})
		expect(() =>
			searchMemoryOutputSchema.parse(res.structuredContent),
		).not.toThrow()
	})

	it("default SupermemoryClient.search passes threshold 0.6 and include: { documents: true } without related/forgotten", async () => {
		const sdkSearchMock = vi.fn().mockResolvedValue({
			searchTime: 10,
			results: [
				{
					id: "mem_1",
					memory: "User prefers dark mode",
					similarity: 0.91,
					isLatest: true,
					isInference: false,
					metadata: {},
					system: { updatedAt: "2025-01-01T00:00:00Z" },
					included: {
						document: {
							id: "doc_1",
							title: null,
							type: null,
							metadata: {},
							summary: null,
							system: {
								createdAt: "2025-01-01T00:00:00Z",
								updatedAt: "2025-01-01T00:00:00Z",
							},
						},
					},
				},
			],
		})

		const smClient = new SupermemoryClient("test-key", "test-ns")
		;(
			smClient as unknown as {
				client: { search: typeof sdkSearchMock }
			}
		).client = { search: sdkSearchMock }

		await smClient.search("theme")
		expect(sdkSearchMock).toHaveBeenCalledTimes(1)
		expect(sdkSearchMock).toHaveBeenCalledWith("test-ns", {
			query: "theme",
			limit: 10,
			searchMode: "memories",
			threshold: 0.6,
			include: { documents: true },
		})
	})
})
