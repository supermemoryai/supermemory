# Changelog

## 2.2.0

- The profile is fetched once per conversation and added to the system instructions, identical on every model call, so the prompt cache keeps the conversation prefix. A failed profile fetch is retried on the next turn.
- Each user turn's search results go on that turn's user message; earlier turns keep their block byte for byte, and tool steps reuse it. Breaking: search results no longer go in the system instructions.
- Prompt-time recall uses a fixed 3s timeout with no retries, so a hung API no longer delays the model call.
- Each turn is saved once with its final reply, including streamed turns, instead of on every model call.
- New `base_url` option on `AgentSupermemory`.
- Requests send `x-sm-source: agent-framework-python` and `x-sm-plugin-version` from the package metadata.

## 2.1.0

- `AgentSupermemory(namespace=...)` names the v5 namespace that scopes memories. All calls use the v5 `/ns/{namespace}/...` routes.
- `container_tag` (constructor argument and attribute) still works as a deprecated alias for `namespace` and warns once per process. Passing both with different values raises `SupermemoryConfigurationError`.
