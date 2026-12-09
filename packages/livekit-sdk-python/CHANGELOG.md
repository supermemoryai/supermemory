# Changelog

## 0.2.0

- Calls only the Supermemory v5 `/ns/{namespace}/...` routes and requires `supermemory>=5.0.0,<6`. The legacy v3/v4 API shuts down on December 31, 2026.
- New `namespace` parameter on `SupermemoryLiveKit`, `bind` and `attach`, and a new `supermemory_namespace` participant attribute.
- `container_tag` and the `supermemory_container_tag` attribute still work as deprecated aliases for `namespace` and warn once. Existing data stays visible, because the namespace is the same string as the former container tag.
- Requests carry `x-sm-source: livekit-python` and `x-sm-plugin-version` headers.
- `forget` by text forgets only memories whose text matches exactly, and reports when nothing matched.

## 0.1.0

- Initial release.
