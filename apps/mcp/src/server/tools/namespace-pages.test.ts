import { Client, InMemoryTransport } from "@modelcontextprotocol/client"
import { McpServer } from "@modelcontextprotocol/server"
import { afterEach, expect, it, vi } from "vitest"
import {
	pickerViewSchema,
	saveViewSchema,
	type SessionInfo,
	uploadViewSchema,
} from "../../shared/types"
import { SupermemoryClient } from "../client"
import { registerContextPrompt } from "../prompts/context"
import { registerNamespacesResource } from "../resources/namespaces"
import { registerProfileResource } from "../resources/profile"
import { register as registerGuidedSave } from "./guided-save"
import { register as registerSelectSpace } from "./select-space"
import { errorResult, type ToolDeps } from "./types"
import { register as registerUploadFile } from "./upload-file"

const baseUrl = "http://api.example.test"

const fullSession: SessionInfo = {
	user: { id: "user-1" },
	accessType: "full",
	scope: { type: "full", permission: "write" },
}

const restrictedSession: SessionInfo = {
	user: { id: "user-1" },
	accessType: "restricted",
	scope: { type: "full", permission: "write" },
	namespaces: [
		{ namespace: "space-0", permission: "write" },
		{ namespace: "space-149", permission: "write" },
	],
}

function resourceText(contents: readonly unknown[]): string {
	const item = contents[0]
	if (
		typeof item !== "object" ||
		item === null ||
		!("text" in item) ||
		typeof item.text !== "string"
	) {
		throw new Error("Expected a text resource")
	}
	return item.text
}

function namespaceFixtures(total: number) {
	return Array.from({ length: total }, (_, i) => ({
		id: `ns-id-${i}`,
		namespace: `space-${i}`,
		description: i === 120 ? "Space on page two" : null,
		documentCount: i,
		memoryCount: i,
		system: {
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: `2026-12-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
		},
	}))
}

function mockApi(stored: ReturnType<typeof namespaceFixtures>) {
	return vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const url = new URL(new Request(input, init).url)
			if (url.pathname === "/ns") {
				const page = Number(url.searchParams.get("page") ?? "1")
				const limit = Number(url.searchParams.get("limit") ?? "100")
				const start = (page - 1) * limit
				return Response.json({
					namespaces: stored.slice(start, start + limit),
					pagination: {
						currentPage: page,
						limit,
						totalItems: stored.length,
						totalPages: Math.ceil(stored.length / limit),
					},
				})
			}
			if (url.pathname.endsWith("/profile")) {
				return Response.json({
					profile: {
						static: [{ id: "mem-1", memory: "Lives in Paris" }],
						dynamic: [],
						buckets: {},
					},
				})
			}
			throw new Error(`Unexpected request: ${url.pathname}`)
		})
}

async function connect({
	total = 150,
	session = fullSession,
	activeNamespace,
}: {
	total?: number
	session?: SessionInfo
	activeNamespace?: string
} = {}) {
	const stored = namespaceFixtures(total)
	const fetchSpy = mockApi(stored)
	const server = new McpServer({ name: "test", version: "1" })
	const client = new Client({ name: "test", version: "1" })
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair()
	const getClient = (namespace?: string) =>
		new SupermemoryClient("fixture", namespace, baseUrl)
	const deps = {
		server,
		actor: {
			userId: "user-1",
			organizationId: "org-1",
			bearerToken: "fixture",
		},
		getClient,
		getSession: async () => session,
		resolveNamespace: async (explicit?: string) =>
			explicit ?? activeNamespace ?? "space-0",
		getActiveNamespace: async () => activeNamespace,
		setActiveNamespace: async () => {},
		errorResult,
	} as unknown as ToolDeps
	registerSelectSpace(deps)
	registerGuidedSave(deps)
	registerUploadFile(deps)
	const resolveSelected = async () => activeNamespace
	const getDefault = async () => activeNamespace ?? "space-0"
	registerNamespacesResource(
		server,
		() => getClient(),
		resolveSelected,
		getDefault,
	)
	registerProfileResource(server, getClient, resolveSelected, getDefault)
	registerContextPrompt(server, getClient, resolveSelected, getDefault)
	await server.connect(serverTransport)
	await client.connect(clientTransport)
	return {
		client,
		fetchSpy,
		close: async () => {
			await client.close()
			await server.close()
		},
	}
}

afterEach(() => {
	vi.restoreAllMocks()
})

it("listNamespaces pages through every space", async () => {
	const stored = namespaceFixtures(250)
	const fetchSpy = mockApi(stored)
	const api = new SupermemoryClient("fixture", undefined, baseUrl)
	const spaces = await api.listNamespaces()
	expect(spaces.map((space) => space.namespace)).toEqual(
		Array.from({ length: 250 }, (_, i) => `space-${i}`),
	)
	expect(fetchSpy).toHaveBeenCalledTimes(3)
})

it("keeps paging when the API returns fewer spaces than the requested limit", async () => {
	const stored = namespaceFixtures(120)
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(async (input, init) => {
			const url = new URL(new Request(input, init).url)
			expect(url.pathname).toBe("/ns")
			const page = Number(url.searchParams.get("page") ?? "1")
			const limit = 50
			const start = (page - 1) * limit
			return Response.json({
				namespaces: stored.slice(start, start + limit),
				pagination: {
					currentPage: page,
					limit,
					totalItems: stored.length,
					totalPages: Math.ceil(stored.length / limit),
				},
			})
		})
	const api = new SupermemoryClient("fixture", undefined, baseUrl)
	const spaces = await api.listNamespaces()
	expect(spaces.map((space) => space.namespace)).toEqual(
		Array.from({ length: 120 }, (_, i) => `space-${i}`),
	)
	expect(fetchSpy).toHaveBeenCalledTimes(3)
})

it("select-space offers every space to the picker", async () => {
	const { client, close } = await connect()
	try {
		const result = await client.callTool({
			name: "select-space",
			arguments: {},
		})
		expect(result.isError).toBeFalsy()
		const picker = pickerViewSchema.parse(result.structuredContent)
		expect(picker.namespaces).toHaveLength(150)
		expect(picker.namespaces.at(-1)?.namespace).toBe("space-149")
		expect(picker.assignedNamespaces).toHaveLength(150)
		expect((result.content as { text: string }[])[0]?.text).toBe(
			"150 spaces available. Select one to set your active context.",
		)
	} finally {
		await close()
	}
})

it("upload-file and guided-save offer writable spaces beyond the first page", async () => {
	const { client, close } = await connect({
		session: restrictedSession,
		activeNamespace: "space-0",
	})
	try {
		const upload = await client.callTool({
			name: "upload-file",
			arguments: {},
		})
		expect(upload.isError).toBeFalsy()
		const uploadView = uploadViewSchema.parse(upload.structuredContent)
		expect(uploadView.writableNamespaces).toEqual(["space-0", "space-149"])
		expect(uploadView.writeBlockedReason).toBeUndefined()

		const save = await client.callTool({
			name: "guided-save",
			arguments: {},
		})
		expect(save.isError).toBeFalsy()
		const saveView = saveViewSchema.parse(save.structuredContent)
		expect(saveView.writableNamespaces).toEqual(["space-0", "space-149"])
		expect(saveView.writeBlockedReason).toBeUndefined()
	} finally {
		await close()
	}
})

it("lists every space in the spaces resource", async () => {
	const { client, close } = await connect({ activeNamespace: "space-0" })
	try {
		const result = await client.readResource({ uri: "supermemory://spaces" })
		const text = resourceText(result.contents)
		expect(text).toContain("150 available")
		expect(text).toContain("- space-149")
	} finally {
		await close()
	}
})

it("finds the active space beyond the first page in the profile resource and context prompt", async () => {
	const { client, close } = await connect({ activeNamespace: "space-120" })
	try {
		const profile = await client.readResource({
			uri: "supermemory://profile",
		})
		const profileText = resourceText(profile.contents)
		expect(profileText).toContain("Space: space-120")
		expect(profileText).toContain("Space on page two")
		expect(profileText).toContain("- Lives in Paris")

		const prompt = await client.getPrompt({
			name: "context",
			arguments: {},
		})
		const promptText = (prompt.messages[0]?.content as { text: string }).text
		expect(promptText).toContain("Active space: space-120")
		expect(promptText).toContain("Space on page two")
	} finally {
		await close()
	}
})
