# Changelog

## 1.2.2

- Memory saves now keep earlier assistant replies when callers append the returned `ChatCompletionMessage` to their history.

## 1.2.1

- Streamed chat completions now save only choice zero to memory, even when alternatives arrive first.

## 1.2.0

- Calls only the v5 `/ns/{namespace}/...` routes and requires `supermemory>=5.0.0,<6`. The legacy v3/v4 routes shut down on December 31, 2026.
- New `namespace` option on `OpenAIMiddlewareOptions` and `SupermemoryToolsConfig`.
- `container_tag` (middleware), `container_tags` and `project_id` (tools) still work as deprecated aliases and warn once. `container_tags` uses its first tag; `project_id="x"` maps to namespace `sm_project_x`. Passing a different `namespace` alongside an alias raises `SupermemoryConfigurationError`.
- `memory_forget` no longer sends `reason` (deprecated and ignored) and forgets by content only on an exact text match. `document_list` accepts up to 100 results per page.
