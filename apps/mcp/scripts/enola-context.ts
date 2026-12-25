// Local stdio entry point. Supermemory Local uses one API key and has no /session.
import { McpServer } from "@modelcontextprotocol/server"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { SupermemoryClient } from "../src/server/client"
import { registerCodeContext } from "../src/server/tools/code-context"
import * as searchMemory from "../src/server/tools/search-memory"
import { errorResult } from "../src/server/tools/types"

function required(name: string): string {
	const value = process.env[name]
	if (!value) throw new Error(`Set ${name} to start the code context server.`)
	return value
}

const namespace = required("SUPERMEMORY_NAMESPACE")
const client = new SupermemoryClient(
	required("SUPERMEMORY_API_KEY"),
	namespace,
	required("SUPERMEMORY_API_URL"),
)
const server = new McpServer({ name: "supermemory-code-context", version: "1" })
const deps = {
	server,
	getClient: () => client,
	resolveNamespace: async (explicit?: string) => {
		if (explicit && explicit !== namespace) {
			throw new Error("This server is bound to another namespace.")
		}
		return namespace
	},
	errorResult,
}
registerCodeContext(deps, {
	namespace,
	url: required("ENOLA_MCP_URL"),
	token: required("ENOLA_TOKEN"),
})
searchMemory.register(deps)
await server.connect(new StdioServerTransport())
