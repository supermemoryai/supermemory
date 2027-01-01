import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, expect, it } from "vitest"
import { SupermemoryClient } from "."

// A real API stand-in, so the SDK builds its own errors from the HTTP answers.
let body: unknown
const server = http.createServer((_, res) => {
	res.writeHead(400, { "content-type": "application/json" })
	res.end(JSON.stringify(body))
})
let baseUrl = ""

beforeAll(async () => {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
	server.close()
})

async function errorOf(call: () => Promise<unknown>): Promise<string> {
	try {
		await call()
	} catch (error) {
		return error instanceof Error ? error.message : String(error)
	}
	throw new Error("the call did not fail")
}

it("shows a 400 string error as it is", async () => {
	body = { error: "Namespace is invalid" }
	const client = new SupermemoryClient("token", "notes", baseUrl)
	expect(await errorOf(() => client.listDocuments())).toBe(
		"Namespace is invalid",
	)
})

it("shows each issue of a 400 validation error with its field", async () => {
	body = {
		success: false,
		error: [
			{
				message: "Too small: expected number to be >=1",
				path: ["limit"],
			},
			{ message: "Invalid option", path: ["sort", 0] },
		],
	}
	const client = new SupermemoryClient("token", "notes", baseUrl)
	expect(await errorOf(() => client.listDocuments())).toBe(
		"limit: Too small: expected number to be >=1; sort.0: Invalid option",
	)
})

it("says the API is unreachable instead of fetch failed", async () => {
	const closed = http.createServer()
	await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve))
	const { port } = closed.address() as AddressInfo
	await new Promise<void>((resolve) => closed.close(() => resolve()))
	const client = new SupermemoryClient(
		"token",
		"notes",
		`http://127.0.0.1:${port}`,
	)
	expect(await errorOf(() => client.listDocuments())).toBe(
		"Network error. Please check your connection.",
	)
}, 30_000)
