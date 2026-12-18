# Enola codebase context for Supermemory

`supermemory-enola` installs the pinned `enola-cli` Python dependency. Use it to sync codebase context to Supermemory and run Enola as a local MCP server.

## Install and sync

Install from this checkout with Python 3.10 or later. Run the following from the Supermemory repository root in an activated Python virtual environment.

```sh
python -m pip install ./integrations/enola
export SUPERMEMORY_API_KEY=your_key
export SUPERMEMORY_NAMESPACE=codebase
supermemory-enola sync /absolute/path/to/checkout
```

The default API URL is `https://api.supermemory.ai`. To use Supermemory Local or another compatible instance, set `SUPERMEMORY_API_URL` to its base URL.

Use a trusted checkout and dedicate one namespace to each checkout. The command runs Enola locally with update checks disabled, validates the snapshot receipt and artifact hashes, and uploads symbols, relationships, findings, and flows. Once Supermemory finishes processing, these records are searchable as chunks.

Run the same sync command after edits. It skips healthy pages with identical content, replaces changed or failed pages, and deletes obsolete pages. The sync output reports the current snapshot ID and the number of pages written and removed. An insertion or deletion can shift page boundaries and trigger additional writes.

## Connect a coding agent

Add a local stdio server to the agent's MCP configuration. Use the absolute path to the `supermemory-enola` executable in your Python environment.

```json
{
  "mcpServers": {
    "enola": {
      "command": "/absolute/path/to/venv/bin/supermemory-enola",
      "args": ["mcp", "/absolute/path/to/checkout"]
    }
  }
}
```

This launches Enola's MCP server. Use `explore` for direct dependencies, `impact_analysis` for transitive dependents, and `locate` to resolve a file-and-line location to an enclosing symbol, its fact ID, and its body hash. Enola also exposes symbol source, dependency paths, baselines, and diffs.

## Use through Supermemory MCP

Set `ENOLA_ORGANIZATION_ID`, `ENOLA_NAMESPACE`, `ENOLA_MCP_URL`, and the secret `ENOLA_TOKEN` on a Supermemory MCP deployment. Use the installed `enola serve` command to serve one fixed repository at an endpoint reachable from the deployment. Supermemory registers `code_context` for the configured organization and checks the caller's access to the namespace on each request.

The repository also includes a local Supermemory MCP adapter that exposes both `search_memory` and `code_context`. With workspace dependencies installed using Bun 1.3.6, run `bun run apps/mcp/scripts/enola-context.ts` from the repository root as a stdio server. Set `ENOLA_MCP_URL`, `ENOLA_TOKEN`, `SUPERMEMORY_NAMESPACE`, `SUPERMEMORY_API_URL`, and `SUPERMEMORY_API_KEY` in the agent's environment.

For file-and-line lookup through `code_context`, pass `{"focus":"apps/mcp/src/server/tools/index.ts:59","mode":"locate"}`.
