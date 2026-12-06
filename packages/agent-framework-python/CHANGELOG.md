# Changelog

## 2.1.0

- `AgentSupermemory(namespace=...)` names the v5 namespace that scopes memories. All calls use the v5 `/ns/{namespace}/...` routes.
- `container_tag` (constructor argument and attribute) still works as a deprecated alias for `namespace` and warns once per process. Passing both with different values raises `SupermemoryConfigurationError`.
