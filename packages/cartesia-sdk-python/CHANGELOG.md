# Changelog

## 0.2.0

- Calls only the Supermemory v5 `/ns/{namespace}` routes (profile, search, document) through `supermemory` 5.x; v3/v4 routes are no longer used.
- New `namespace` parameter scopes memory reads and writes.
- `container_tag` is a deprecated alias for `namespace` and warns once per process; passing both with different values raises `ConfigurationError`.
- `container_tags` is deprecated and ignored: a v5 document lives in exactly one namespace, so messages are stored only in `namespace` (reads always used the primary tag, so existing data stays visible).
