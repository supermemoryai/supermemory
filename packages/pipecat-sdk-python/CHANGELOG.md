# Changelog

## 0.3.1

- All calls use the v5 `/ns/{namespace}/...` routes; `user_id` is the v5 namespace.
- New `namespace` attribute. The `container_tag` attribute still works as a deprecated alias for `namespace` and warns once per process.
