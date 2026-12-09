import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { $ } from "bun"

const ROOT = path.resolve(import.meta.dir, "../..")
const VERSIONS = ["4", "5", "6", "7"]

const fixture = (major: string) => `
import OpenAI from "openai"
import {
	createToolCallExecutor,
	getToolDefinitions,
	withSupermemory,
} from "@supermemory/tools/openai"

const PROFILE_FACT = "User prefers dark mode"
const openaiBodies: unknown[] = []
const memoryPaths: string[] = []

const completion = { id: "c1", object: "chat.completion", created: 0, model: "m", choices: [{ index: 0, finish_reason: "stop", logprobs: null, message: { role: "assistant", content: "ok", refusal: null } }] }
const chunk = (delta: object, finish: string | null) => \`data: \${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\\n\\n\`
const reply = { id: "r1", object: "response", created_at: 0, model: "m", status: "completed", output: [{ type: "message", id: "m1", status: "completed", role: "assistant", content: [{ type: "output_text", text: "ok", annotations: [] }] }] }

const server = Bun.serve({
	port: 0,
	async fetch(req) {
		const route = new URL(req.url).pathname
		if (route.startsWith("/openai/")) {
			const body = (await req.json()) as { stream?: boolean }
			openaiBodies.push(body)
			if (route.endsWith("/responses")) return Response.json(reply)
			if (body.stream)
				return new Response(chunk({ role: "assistant", content: "o" }, null) + chunk({ content: "k" }, "stop") + "data: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } })
			return Response.json(completion)
		}
		memoryPaths.push(route)
		if (route.endsWith("/profile"))
			return Response.json({ profile: { static: [{ id: "s0", memory: PROFILE_FACT }], dynamic: [], buckets: {} } })
		if (route.endsWith("/search")) return Response.json({ results: [], searchTime: 1 })
		return Response.json({ id: "doc_1", status: "queued" })
	},
})
const baseUrl = \`http://127.0.0.1:\${server.port}\`
const fail = (message: string): never => {
	throw new Error(\`openai@${major}: \${message}\`)
}
const sawProfile = () => JSON.stringify(openaiBodies.at(-1)).includes(PROFILE_FACT)
const saves = () => memoryPaths.filter((p) => !p.endsWith("/profile") && !p.endsWith("/search")).length

// Saving is fire-and-forget, so wait for the request to land.
const savedAfter = async (count: number) => {
	for (let i = 0; i < 50 && saves() < count; i++) await Bun.sleep(20)
	if (saves() < count) fail("the finished turn was not saved")
}

const client = new OpenAI({ apiKey: "sk-test", baseURL: \`\${baseUrl}/openai/v1\` })
const wrapped: OpenAI = withSupermemory(client, { apiKey: "sm_test", namespace: "user_1", id: "conv_1", baseUrl })

const chat = await wrapped.chat.completions.create({ model: "m", messages: [{ role: "user", content: "hi" }] })
if (chat.choices[0]?.message.content !== "ok") fail("chat completion was not returned")
if (!sawProfile()) fail("profile was not injected into the chat messages")
await savedAfter(1)

const stream = await wrapped.chat.completions.create({
	model: "m",
	stream: true,
	messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }, { role: "user", content: "again" }],
})
let streamed = ""
for await (const part of stream) streamed += part.choices[0]?.delta?.content ?? ""
if (streamed !== "ok") fail(\`stream yielded "\${streamed}"\`)
await savedAfter(2)

const { data, response } = await wrapped.chat.completions
	.create({ model: "m", messages: [{ role: "user", content: "hi" }] })
	.withResponse()
if (data.choices[0]?.message.content !== "ok" || response.status !== 200)
	fail("withResponse() lost the data or the response")

const responses = await wrapped.responses.create({ model: "m", input: "hi" })
if (responses.output_text !== "ok") fail("responses output_text was not returned")
if (!sawProfile()) fail("profile was not injected into the responses instructions")

if (getToolDefinitions()[0]?.function.name !== "searchMemories") fail("tool definitions changed")
const execute = createToolCallExecutor("sm_test", { baseUrl })
const result = JSON.parse(
	await execute({ id: "t1", type: "function", function: { name: "searchMemories", arguments: JSON.stringify({ informationToGet: "theme" }) } }),
)
if (!result.success) fail(\`tool call failed: \${JSON.stringify(result)}\`)

server.stop(true)
console.log("openai@${major}: withSupermemory and tools OK")
`

const work = await mkdtemp(path.join(tmpdir(), "sm-tools-openai-compat-"))
try {
	await $`bun run build`.cwd(ROOT).quiet()
	const packed = await $`npm pack --silent --pack-destination ${work}`
		.cwd(ROOT)
		.text()
	const tarball = path.join(work, packed.trim().split("\n").at(-1) ?? "")

	for (const major of VERSIONS) {
		const app = path.join(work, `openai-v${major}`)
		await Bun.write(
			path.join(app, "package.json"),
			JSON.stringify({
				type: "module",
				dependencies: {
					"@supermemory/tools": `file:${tarball}`,
					openai: `^${major}`,
					supermemory: "latest",
					typescript: "^5.9.2",
					"@types/bun": "^1.2.21",
				},
			}),
		)
		await Bun.write(
			path.join(app, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: {
					target: "ES2022",
					module: "ESNext",
					moduleResolution: "bundler",
					strict: true,
					noEmit: true,
					skipLibCheck: true,
					types: ["bun"],
				},
				files: ["app.ts"],
			}),
		)
		await Bun.write(path.join(app, "app.ts"), fixture(major))
		await $`npm install --silent --no-audit --no-fund`.cwd(app).quiet()
		const installed = (
			await Bun.file(path.join(app, "node_modules/openai/package.json")).json()
		).version
		if (installed.split(".")[0] !== major)
			throw new Error(`openai@${major}: npm installed openai@${installed}`)
		const nested = await Bun.file(
			path.join(
				app,
				"node_modules/@supermemory/tools/node_modules/openai/package.json",
			),
		).exists()
		if (nested)
			throw new Error(
				`openai@${installed}: a second copy of openai was installed under @supermemory/tools`,
			)
		const tsc = await $`npx tsc -p .`.cwd(app).nothrow().quiet()
		if (tsc.exitCode !== 0)
			throw new Error(`openai@${installed}: typecheck failed\n${tsc.stdout}`)
		await $`bun app.ts`.cwd(app)
	}
} finally {
	await rm(work, { recursive: true, force: true })
}
