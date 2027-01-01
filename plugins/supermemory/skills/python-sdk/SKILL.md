---
name: python-sdk
description: Use the Supermemory Python SDK (supermemory≥5) — namespace-first add/search/profile, search_mode, dreaming readiness, and how container_tag in older wrappers maps to namespace. Use when writing or migrating Python integrations.
---

# Supermemory Python SDK

```bash
pip install -U supermemory
# Optional: pip install 'supermemory[aiohttp]' for async HTTP extras
```

Requires Python 3.10+. Set `SUPERMEMORY_API_KEY`. Create keys at https://console.supermemory.ai.

## Namespace-first API

Every memory call takes the **namespace** as the first argument (one user, workspace, or space).

```python
import os
from supermemory import Supermemory

client = Supermemory(api_key=os.environ.get("SUPERMEMORY_API_KEY"))
ns = "user_123"

client.add(
    ns,
    content="User prefers TypeScript and dark mode",
    dreaming="instant",  # optional; default "dynamic" batches extraction
)

response = client.search(
    ns,
    query="language preference",
    search_mode="hybrid",  # "chunks" | "memories" | "hybrid"
)
profile = client.profile(ns).profile
```

Async client: `AsyncSupermemory` (used by several packages in this monorepo).

Self-host:

```python
client = Supermemory(
    api_key=os.environ["SUPERMEMORY_API_KEY"],
    base_url="http://localhost:6767",
)
```

Needs `supermemory-server` ≥ 0.0.9 for v5 routes (`npx supermemory local`).

## Auth and HTTP

- Header: `Authorization: Bearer $SUPERMEMORY_API_KEY` only
- Write: `POST /ns/{namespace}/document`
- Search: `POST /ns/{namespace}/search`
- Profile: `POST /ns/{namespace}/profile`

## Readiness

Documents process asynchronously:

- `system.status == "done"` → content/chunks ready for chunk search
- `system.dreamingStatus == "done"` → extracted memories / profile settled

Poll the document or use `dreaming="instant"` when you need memories immediately (costs an extra operation).

## Spaces and container tags

- **v5 SDK:** pass the space/user id as the namespace string.
- **Older wrappers** in this repo may still name the parameter `container_tag` or `user_id` but pass that value through as the namespace (e.g. Agent Framework 2.x, Pipecat `user_id`, Cartesia `container_tag`). Prefer reading each package README; do not invent a second scoping header.

Do **not** call deprecated shapes: `client.add(content=..., container_tag=...)`, `client.profile(q=...)`, `/v3/documents`, `/v4/search`.

## Related packages in this repo

| Package | PyPI / path |
|---------|-------------|
| OpenAI tools/middleware | `supermemory-openai-sdk` → `packages/openai-sdk-python` |
| Microsoft Agent Framework | `supermemory-agent-framework` → `packages/agent-framework-python` |
| LiveKit Agents | `supermemory-livekit` (not on PyPI yet) → `packages/livekit-sdk-python` |
| Pipecat | `supermemory-pipecat` → `packages/pipecat-sdk-python` |
| Cartesia Line | `supermemory-cartesia` → `packages/cartesia-sdk-python` |

See the `framework-integrations` skill for usage patterns. OpenAI (`supermemory-openai-sdk`) and Cartesia still pin `supermemory<5`; LiveKit still makes 3.x `container_tag` calls and is not on PyPI yet. Pipecat and Agent Framework 2.x already use `supermemory>=5`. Match the package’s declared dependency when coding.

## Troubleshooting

| Issue | Fix |
|-------|-----|
| Import / API mismatch | Upgrade to `supermemory` 5.x unless the package pins 3.x |
| Empty profile after write | Wait for `dreamingStatus` or set `dreaming="instant"` |
| Wrong user’s memories | Confirm the namespace / `container_tag` / `user_id` string is stable and unique |
| 401 | Export `SUPERMEMORY_API_KEY`; no alternate API-key headers |

Docs: https://supermemory.ai/docs · Migration: https://supermemory.ai/docs/migration/api-v5
