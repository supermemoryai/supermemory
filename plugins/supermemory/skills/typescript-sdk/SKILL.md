---
name: typescript-sdk
description: Use the Supermemory TypeScript/JavaScript SDK (supermemory@5) and @supermemory/tools — add/search/profile with namespaces, hybrid search, dreaming readiness, AI SDK / OpenAI / Mastra / VoltAgent tools and middleware. Use when writing or migrating TS/JS integrations.
---

# Supermemory TypeScript SDK

## Packages

| Package | Role |
|---------|------|
| `supermemory` (≥5) | Core client: `add`, `search`, `profile`, documents |
| `@supermemory/tools` | Agent tools + `withSupermemory` middleware (AI SDK, OpenAI, Mastra, VoltAgent, Claude memory) |

```bash
npm i supermemory
npm i @supermemory/tools   # when building agents / chat apps
```

Set `SUPERMEMORY_API_KEY`. Optional self-host: `new Supermemory({ apiKey, baseUrl: "http://localhost:6767" })`.

## Namespace-first client

```typescript
import { Supermemory } from "supermemory"

const sm = new Supermemory({ apiKey: process.env.SUPERMEMORY_API_KEY! })
const ns = "user_123" // one user / tenant / space

// Add a document (memories extracted async unless dreaming: "instant")
const doc = await sm.add(ns, {
	content: "User prefers dark mode and TypeScript.",
	metadata: { source: "onboarding" },
	dreaming: "instant",
})

// Search — hybrid = memories + chunks (default)
const { results } = await sm.search(ns, {
	query: "UI preferences",
	limit: 10,
	searchMode: "hybrid", // "chunks" | "memories" | "hybrid"
})

// Profile — static + dynamic facts
const { profile } = await sm.profile(ns)
```

### Readiness

Processing is async. Before trusting chunk search, wait until the document’s `system.status === "done"`. Before trusting extracted memories or profile, wait until `system.dreamingStatus === "done"`.

### Spaces / tags

In v5 the isolation key is the **namespace** (path / first SDK arg). Product “spaces” and older `containerTag` values map here. Do not pass `containerTag` on `add`/`search`/`profile`. For multi-space apps, pick one namespace per call.

## @supermemory/tools

Entry points (see `packages/tools/README.md`):

| Import | Stack |
|--------|--------|
| `@supermemory/tools/ai-sdk` | Vercel AI SDK tools + `withSupermemory` |
| `@supermemory/tools/openai` | OpenAI function tools + middleware |
| `@supermemory/tools/mastra` | Mastra processors / wrapper |
| `@supermemory/tools/voltagent` | VoltAgent hooks wrapper |
| `@supermemory/tools/claude-memory` | Claude `memory_20250818` backed by Supermemory |

### AI SDK tools

```typescript
import { supermemoryTools } from "@supermemory/tools/ai-sdk"
import { generateText, stepCountIs } from "ai"
import { openai } from "@ai-sdk/openai"

const tools = supermemoryTools(process.env.SUPERMEMORY_API_KEY!, {
	namespace: "user_123",
})

const result = await generateText({
	model: openai("gpt-5"),
	messages: [{ role: "user", content: "What do you remember about my preferences?" }],
	tools,
	stopWhen: stepCountIs(5),
})
```

Tools: `searchMemories`, `addMemory`, `getProfile`, `documentList`, `documentAdd`, `documentDelete`, `memoryForget`. Only expose delete/forget when the agent is allowed to remove data. `memoryId` ≠ `documentId`.

### Middleware

```typescript
import { withSupermemory } from "@supermemory/tools/ai-sdk"
import { openai } from "@ai-sdk/openai"
import { generateText } from "ai"

const model = withSupermemory(openai("gpt-5"), {
	namespace: "user_123",
	id: "conversation-456", // groups turns into one document
	// mode: "profile" | "query" | "full"
})

await generateText({
	model,
	messages: [{ role: "user", content: "Where do I live?" }],
})
```

v3 tools migration: one `namespace` (not `containerTags` / `projectId`); `id` not `customId`. Guide: https://supermemory.ai/docs/migration/tools-v3-upgrade

## Troubleshooting

- **Empty results after add** — wait for `status` / `dreamingStatus`, or use `dreaming: "instant"`.
- **Type errors on `containerTag`** — you are on v5 types; move the tag to the namespace argument.
- **AI SDK peer** — install `ai` yourself for the `ai-sdk` entry; supports AI SDK 5–7.
- **Self-host** — need server ≥ 0.0.9 for v5 routes.

Docs: https://supermemory.ai/docs · Source: published `supermemory` SDK (external) + `packages/tools` in this repo.
