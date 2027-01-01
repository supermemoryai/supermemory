---
name: mcp
description: Connect to and use the Supermemory hosted MCP server (https://mcp.supermemory.ai/mcp) with OAuth — tools for search, profile, documents, spaces, and MCP Apps. Use when configuring MCP clients or working in apps/mcp.
---

# Supermemory MCP Server

Hosted URL:

```text
https://mcp.supermemory.ai/mcp
```

Source in this repo: `apps/mcp`. Docs: https://supermemory.ai/docs/supermemory-mcp/mcp

This is the **memory** MCP (OAuth, user memories). It is not the docs MCP at `https://supermemory.ai/docs/mcp`.

## Client config

Claude Code / HTTP MCP style (also shipped as `plugins/supermemory/.mcp.json`):

```json
{
	"mcpServers": {
		"supermemory": {
			"type": "http",
			"url": "https://mcp.supermemory.ai/mcp"
		}
	}
}
```

Some clients omit `type` and only set `url`. Complete the OAuth browser flow when prompted. Discovery uses `/.well-known/oauth-protected-resource/mcp`.

## Runtime model

- Fresh MCP server per HTTP request; OAuth validated every time
- Active **space** (namespace) stored per authenticated user in a Durable Object
- Space resolution order: explicit `namespace` on the tool/prompt → durable active space → default `sm_project_default`
- Explicit `namespace` overrides apply to that call only (they do not change the active space)

## Model-visible tools

| Tool | Purpose |
|------|---------|
| `search_memory` | Search memories in a space |
| `get_profile` | Stable + recent profile context |
| `list_documents` | Document metadata / summaries |
| `get_document` | One document’s content by ID |
| `list_memories` | Extracted memories + source document IDs |
| `list_spaces` | Spaces visible to the account |
| `who_am_i` | Identity, access, active space |
| `add_memory` | Accept a document for async extraction (legacy `action: "forget"` still supported) |
| `forget_memory` | Forget a memory matching supplied content |

Document fields: `status` (`done` = content ready), `dreamingStatus` (`dreaming` / `done` for extraction). Neither alone guarantees searchable memories until dreaming finishes.

## MCP Apps (UI)

Launchers: `select-space`, `memory-graph`, `guided-save`, `upload-file`. App-only tools (`set-active-tag`, `save-memory`, `prepare-file-upload`, `fetch-graph-data`) are hidden from the model.

Resources: `supermemory://profile`, `supermemory://spaces`, plus embedded app UI resources.

## Local / contributor workflow

```bash
bun install
bun run --cwd apps/mcp dev   # see apps/mcp/README.md and package.json scripts
```

Do not commit secrets; use `.dev.vars` from `.dev.vars.example`.

## Troubleshooting

- **401 / auth loop** — finish OAuth; confirm the client supports remote HTTP MCP + OAuth
- **Wrong space** — call `list_spaces` / `who_am_i`, or pass `namespace`; use the space picker app to set active space
- **Empty search after save** — check `dreamingStatus` on the document
- **Confused with docs MCP** — docs search is `https://supermemory.ai/docs/mcp`; memory is `https://mcp.supermemory.ai/mcp`

## Relation to end-user plugins

Claude Code / Cursor / Codex / OpenCode plugins wrap this API for persistent coding-agent memory. Those ship separately (`supermemoryai/claude-supermemory`, etc., consolidating toward `supermemoryai/plugins`). This skill is for configuring the MCP server itself or building against it.
