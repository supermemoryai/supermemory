---
name: supermemory
description: Supermemory is a memory and context engine for AI agents (v5 API). Use when adding persistent memory, user profiles, hybrid RAG/search, the hosted MCP server, or framework integrations. Teaches install, namespaces, add/search/profile, readiness, and where to go next (TypeScript/Python SDKs, MCP, packages/* tools).
---

# Supermemory

Supermemory is the memory and context layer for AI: it extracts facts, maintains user profiles, handles updates and forgetting, and runs hybrid search (memories + document chunks) through one API.

Docs: https://supermemory.ai/docs · Agent docs index: https://supermemory.ai/docs/llms.txt · Console: https://console.supermemory.ai

## When to use this skill

- Persist preferences, facts, and project context across sessions
- Personalize agents with profiles (~50ms) plus targeted search
- Ingest documents/URLs and retrieve with hybrid RAG + memory
- Wire the hosted MCP server or a package in `packages/`

For deep dives, also load the sibling skills in this plugin: `typescript-sdk`, `python-sdk`, `mcp`, `framework-integrations`.

## Install

Create an API key in the [console](https://console.supermemory.ai), set `SUPERMEMORY_API_KEY`, then:

```bash
npm i supermemory          # TypeScript / JavaScript (v5+)
pip install -U supermemory # Python 3.10+
```

CLI helpers (from any project):

```bash
npx supermemory setup --prompt   # integration prompt for the current project
npx supermemory help --json      # machine-readable CLI list
npx supermemory@latest migrate --prompt  # v3/v4 → v5 migration prompt
```

Current packaged skill upstream (optional): `npx skills add https://github.com/supermemoryai/skills --skill supermemory`

## Core model (v5)

1. **Namespace first.** Every add/search/profile/list call takes one namespace in the URL path (SDK: first argument). One user, workspace, or tenant per namespace. Never put the namespace only in the body or a custom header.
2. **Auth.** `Authorization: Bearer $SUPERMEMORY_API_KEY` only.
3. **Write.** `POST https://api.supermemory.ai/ns/{namespace}/document`
4. **Search.** `POST https://api.supermemory.ai/ns/{namespace}/search` — `searchMode`: `hybrid` (default), `chunks` (RAG), `memories` (extracted facts). TypeScript: `searchMode`; Python: `search_mode`.
5. **Profile.** `POST https://api.supermemory.ai/ns/{namespace}/profile`
6. **Readiness (async).** Wait until `system.status` is `done` before relying on chunks; wait until `system.dreamingStatus` is `done` before relying on extracted memories or the profile.

Legacy `containerTag` / `containerTags` in product docs often map to **namespace**. Spaces in the MCP/UI are namespaces. Scoped-key creation (`POST /v3/auth/scoped-key`) still accepts `containerTag(s)` — that is the exception.

### Quick TypeScript

```typescript
import { Supermemory } from "supermemory"

const supermemory = new Supermemory({ apiKey: process.env.SUPERMEMORY_API_KEY })

await supermemory.add("user_123", {
	content: "User prefers TypeScript",
	dreaming: "instant", // process now (extra op); default "dynamic" batches extraction
})

const { results } = await supermemory.search("user_123", { query: "language preference" })
const { profile } = await supermemory.profile("user_123")
```

### Quick Python

```python
import os
from supermemory import Supermemory

client = Supermemory(api_key=os.environ.get("SUPERMEMORY_API_KEY"))

client.add("user_123", content="User prefers TypeScript", dreaming="instant")
response = client.search("user_123", query="language preference")
profile = client.profile("user_123").profile
```

Self-host: `npx supermemory local` (default `http://localhost:6767`). Point SDKs with `baseUrl` / `base_url`. Needs `supermemory-server` v0.0.9+ for v5 routes.

## Do not use (deprecated / wrong)

- Endpoints: `/v1/...`, `/v3/documents`, `/v3/search`, `/v4/search`, `/v4/profile`, `/v4/memories`
- Headers: `x-supermemory-api-key`, `x-api-key`, `x-sm-user-id`
- Body keys: `containerTag` / `containerTags` on memory calls (use namespace in path), `customId` (use `id`), `entityContext` (use `supportingContext`), `filterByMetadata` (use `group`), `documentDate` (use `date`), `q` (use `query`), `filters` (use `filter`)
- SDK: `client.add({ containerTag })`, `client.search.execute`, `client.memories.add`, `client.profile({ q })`

The in-repo `skills/supermemory` tree is an older v3/v4 copy (see `AGENTS.md`). Prefer this skill, the sibling skills in this plugin, `AGENTS.md`, and https://supermemory.ai/docs.

## MCP (hosted)

URL: `https://mcp.supermemory.ai/mcp` (OAuth). Bundle format:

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

See the `mcp` skill and https://supermemory.ai/docs/supermemory-mcp/mcp. Source: `apps/mcp` in this repo.

## Agent tools vs middleware

| Path | When | Packages |
|------|------|----------|
| Tools | Model decides when to search/add/list/forget | `@supermemory/tools/ai-sdk`, `supermemory-openai-sdk`, … |
| Middleware | Auto-inject profile and optionally save turns | `@supermemory/tools/*`, Python OpenAI / Agent Framework / voice SDKs |

Canonical tool set (7 ops): `searchMemories`, `addMemory`, `getProfile`, `documentList`, `documentAdd`, `documentDelete`, `memoryForget` (snake_case in Python). `memoryId` ≠ `documentId`. Details: `typescript-sdk` / `framework-integrations` skills and `packages/tools/README.md`.

## End-user coding-agent plugins (separate)

This marketplace teaches **integration**. Runtime memory plugins for Claude Code, Cursor, Codex, OpenCode, etc. live in dedicated repos (and are consolidating into `supermemoryai/plugins` — see open PR [#1918](https://github.com/supermemoryai/supermemory/pull/1918)):

- https://github.com/supermemoryai/claude-supermemory
- https://github.com/supermemoryai/cursor-supermemory
- https://github.com/supermemoryai/codex-supermemory
- https://github.com/supermemoryai/opencode-supermemory
- https://github.com/supermemoryai/muse-supermemory
- https://github.com/supermemoryai/openclaw-supermemory

Do not conflate those install flows with this skills marketplace.

## Troubleshooting

| Symptom | Check |
|---------|--------|
| Empty search / profile | `system.status` / `system.dreamingStatus` not `done` yet; retry or use `dreaming: "instant"` on write |
| 401 | Missing/invalid `SUPERMEMORY_API_KEY`; use Bearer auth only |
| Wrong isolation | Namespace mismatch — one namespace per user/tenant; spaces ≠ multiple tags on one call |
| Old SDK samples fail | On v3/v4 shapes — run migrate prompt or rewrite to namespace-first v5 |
| MCP auth loops | Complete OAuth in the client; resource metadata at `/.well-known/oauth-protected-resource/mcp` |
| Self-host 404 on v5 | Upgrade `supermemory-server` to ≥ 0.0.9 |

## Repo map for contributors

- `apps/mcp` — hosted MCP server
- `packages/tools` — `@supermemory/tools` (AI SDK, OpenAI, Mastra, VoltAgent, Claude memory)
- `packages/openai-sdk-python`, `agent-framework-python`, `livekit-sdk-python`, `pipecat-sdk-python`, `cartesia-sdk-python`
- `AGENTS.md` — source of truth for agents working in or against this repo
