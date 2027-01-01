import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { textContent, type ToolDeps } from "./types"

interface RepositoryBinding {
	url: string
	token: string
	namespace: string
}

const modeSchema = z.enum(["explore", "impact", "locate"]).default("explore")

async function queryCodeContext(
	binding: RepositoryBinding,
	focus: string,
	mode: z.output<typeof modeSchema>,
): Promise<string> {
	const transport = new StreamableHTTPClientTransport(new URL(binding.url), {
		requestInit: {
			headers: { Authorization: `Bearer ${binding.token}` },
			redirect: "error",
		},
	})
	const client = new Client({ name: "supermemory-code-context", version: "1" })
	const call = async (name: string, args: Record<string, unknown>) => {
		const result = await client.callTool({ name, arguments: args })
		if (result.isError) throw new Error("Enola query failed")
		return z
			.array(z.object({ type: z.literal("text"), text: z.string() }))
			.min(1)
			.parse(result.content)
			.map((item) => item.text)
			.join("\n")
	}
	try {
		await client.connect(transport)
		const receiptArgs = { output_mode: "summary" }
		const receipt = await call("snapshot_receipt", receiptArgs)
		const queries = {
			explore: () => call("explore", { focus, max_tokens: 2000 }),
			impact: () =>
				call("impact_analysis", {
					target: focus,
					output_mode: "compact",
					max_tokens: 2000,
				}),
			locate: () => call("locate", { locations: [focus] }),
		}
		const result = await queries[mode]()
		if (receipt !== (await call("snapshot_receipt", receiptArgs))) {
			throw new Error("Snapshot changed")
		}
		return `${result}\n\n${receipt}`
	} catch {
		throw new Error(
			"Could not read a consistent Enola snapshot. Retry the query.",
		)
	} finally {
		await transport.terminateSession().catch(() => {})
		await client.close()
	}
}

export function registerCodeContext(
	deps: Pick<
		ToolDeps,
		"server" | "resolveNamespace" | "getClient" | "errorResult"
	>,
	binding: RepositoryBinding,
) {
	deps.server.registerTool(
		"code_context",
		{
			title: "Query Codebase Context",
			description:
				"Explore a file or symbol in the repository linked to a space. Use impact to find transitive dependents or locate to resolve a source line to Enola symbol stamps. Includes the Enola snapshot receipt.",
			inputSchema: z.object({
				focus: z
					.string()
					.trim()
					.min(1)
					.max(512)
					.describe("File or symbol. For locate, use file:line."),
				mode: modeSchema,
				namespace: optionalNamespaceSchema,
			}),
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async ({ namespace, focus, mode }) => {
			try {
				if (mode === "locate" && !/^.+:[1-9][0-9]*$/.test(focus)) {
					throw new Error(
						"Use file:line with a positive line number for locate.",
					)
				}
				const selected = await deps.resolveNamespace(namespace)
				if (
					selected !== binding.namespace ||
					(await deps.getClient(selected).getNamespace(selected))?.namespace !==
						selected
				) {
					throw new Error("Code context is unavailable for this space.")
				}
				return {
					content: [textContent(await queryCodeContext(binding, focus, mode))],
				}
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
