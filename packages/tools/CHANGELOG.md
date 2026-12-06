# @supermemory/tools changelog

## 4.0.0 (unreleased)

### Breaking changes

- `namespace` is required. The tools, every `withSupermemory`, the Mastra processors, the VoltAgent hooks and the Claude memory tool throw at construction when it is missing or blank. 3.x fell back to `sm_project_default`, so every end user shared one memory space. In TypeScript, `SupermemoryToolsConfig.namespace` and the config argument of the tool factories and `createClaudeMemoryTool` are no longer optional.
- `mode` defaults to `"full"` in every middleware (AI SDK, OpenAI, Mastra, VoltAgent): the profile once per conversation plus a memories search on each user turn. 3.x defaulted to `"profile"`.

### Migrating from 3.x

- Pass one namespace per end user, such as ``namespace: `user_${userId}` ``.
- To keep reading data that 3.x wrote without a namespace, pass `namespace: "sm_project_default"`.
- To keep the 3.x retrieval behavior, pass `mode: "profile"`.

See "Migrating from 3.x" in the README for a before and after example.
