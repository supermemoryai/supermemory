---
name: supermemory
description: Build with the Supermemory v5 API and SDKs. This copy only points to the maintained skill in supermemoryai/skills; install that one instead. Use when an application needs persistent memory, per-user profiles, or semantic search over documents.
---

# Supermemory (moved)

The maintained Supermemory skill lives in [supermemoryai/skills](https://github.com/supermemoryai/skills/tree/main/supermemory). Install it instead of this copy:

```bash
npx skills add https://github.com/supermemoryai/skills --skill supermemory
```

If you can't install it, read it before writing any Supermemory code: https://raw.githubusercontent.com/supermemoryai/skills/main/supermemory/SKILL.md

Until then, the rules that matter most:

- Use the v5 routes only: `POST /ns/{namespace}/document`, `/ns/{namespace}/search`, `/ns/{namespace}/profile`. In the SDKs (`supermemory` 5.x), the namespace is the first argument: `client.add("user_123", { content })`.
- One namespace per end user. The first write creates it.
- Do not use `/v3/` or `/v4/` routes, `containerTag`, `containerTags` or `container_tag`. They shut down on December 31, 2026. To upgrade existing code, run `npx supermemory@latest migrate`.
