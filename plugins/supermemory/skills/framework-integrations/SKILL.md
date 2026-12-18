---
name: framework-integrations
description: Integrate Supermemory via monorepo packages — @supermemory/tools (AI SDK, OpenAI, Mastra, VoltAgent, Claude memory), supermemory-openai-sdk, supermemory-agent-framework, livekit, pipecat, and cartesia. Use when wiring memory into an existing agent framework.
---

# Framework integrations

All paths below are in this monorepo under `packages/`. Read the package README before changing public APIs. OpenAI and Cartesia still pin `supermemory<5`; LiveKit still uses 3.x `container_tag` calls. Pipecat and Agent Framework 2.x are already on the v5 SDK.

## TypeScript — `@supermemory/tools`

```bash
npm i @supermemory/tools
```

| Import | Use |
|--------|-----|
| `@supermemory/tools/ai-sdk` | `supermemoryTools`, individual tools, `withSupermemory` |
| `@supermemory/tools/openai` | OpenAI tool defs + executor, client middleware |
| `@supermemory/tools/mastra` | Input/output processors or config wrapper |
| `@supermemory/tools/voltagent` | `withSupermemory` via hooks |
| `@supermemory/tools/claude-memory` | Claude memory tool files stored as Supermemory documents |

Configure with **`namespace: string`** (v5). Middleware also needs an **`id`** for the conversation document. See `packages/tools/README.md` and the `typescript-sdk` skill.

## Python — OpenAI (`supermemory-openai-sdk`)

```bash
pip install supermemory-openai-sdk
# optional: pip install 'supermemory-openai-sdk[async]'
```

- Middleware: `with_supermemory(openai_client, OpenAIMiddlewareOptions(container_tag=..., custom_id=..., mode="full"|"profile"|"query"))`
- Tools: `SupermemoryTools(api_key, {"container_tags": ["user_123"]})` then `get_tool_definitions()` / `execute_memory_tool_calls`

Pinned to older SDK lines in this repo; follow the package README’s parameter names (`container_tag`, `custom_id`). Path: `packages/openai-sdk-python`.

## Python — Microsoft Agent Framework (`supermemory-agent-framework`)

```bash
pip install "supermemory-agent-framework>=2.0.0,<3" agent-framework-openai
```

Uses Supermemory Python SDK ≥5. Connection still takes `container_tag`; tools call `client.search(container_tag, ...)` / `add` / profile with that value as the **namespace**.

```python
from supermemory_agent_framework import (
    AgentSupermemory,
    SupermemoryChatMiddleware,
    SupermemoryMiddlewareOptions,
    SupermemoryTools,
    SupermemoryContextProvider,
)

conn = AgentSupermemory(api_key="...", container_tag="user-123")
middleware = SupermemoryChatMiddleware(
    conn,
    options=SupermemoryMiddlewareOptions(mode="full", add_memory="always"),
)
tools = SupermemoryTools(conn).get_tools()
```

Also offers `SupermemoryContextProvider` for session-scoped context (Mem0-like pattern). Path: `packages/agent-framework-python`.

## Python — LiveKit Agents (`supermemory-livekit`)

Not on PyPI yet — install from `packages/livekit-sdk-python`.

`SupermemoryLiveKit` + `SupermemoryAgent`: bind a stable caller `container_tag` (participant identity or attribute `supermemory_container_tag`), `preload` / `enrich` chat context, `attach` to `AgentSession`, expose `memory.tools()`.

## Python — Pipecat (`supermemory-pipecat`)

```bash
pip install supermemory-pipecat
```

v0.2.0 expects Supermemory SDK v5. Pass `user_id=` (used as namespace) and optional `session_id=` (document `id`):

```python
from supermemory_pipecat import SupermemoryPipecatService

memory = SupermemoryPipecatService(
    api_key=os.getenv("SUPERMEMORY_API_KEY"),
    user_id="user-123",
    session_id="conversation-456",
)
# Insert `memory` in the Pipecat Pipeline before the LLM
```

Modes: `profile` / `query` / `full`. Path: `packages/pipecat-sdk-python`.

## Python — Cartesia Line (`supermemory-cartesia`)

```bash
pip install supermemory-cartesia
```

Wrap a Cartesia `LlmAgent` with `SupermemoryCartesiaAgent(agent=..., container_tag=..., custom_id=...)`. Path: `packages/cartesia-sdk-python`.

## Choosing an integration

| Goal | Prefer |
|------|--------|
| Vercel AI SDK / Next chat | `@supermemory/tools/ai-sdk` |
| OpenAI JS or Python | `@supermemory/tools/openai` or `supermemory-openai-sdk` |
| Microsoft Agent Framework | `supermemory-agent-framework` |
| Voice (LiveKit / Pipecat / Cartesia) | matching `supermemory-*` package |
| Any MCP client | Hosted MCP (`mcp` skill) |
| Raw control | `supermemory` TS/Python SDK (`typescript-sdk` / `python-sdk` skills) |

## Guardrails

- Do not bump publish versions in these packages unless asked (`AGENTS.md`).
- Do not migrate OpenAI, Cartesia, or LiveKit Python packages to v5 unless asked (`AGENTS.md`). Pipecat and Agent Framework are already on v5.
- Never commit `.env` or API keys.
- For product plugins that give Claude/Cursor/Codex memory as a user, point to the dedicated plugin repos / plugins hub — not these library packages alone.
