"""Utility functions for Supermemory Pipecat integration."""

import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Union

_DYNAMIC_DATE_PREFIX = re.compile(
    r"^\s*(?:\[recent\]\s*)?(?:\[\d{4}-\d{2}-\d{2}\]\s*)?",
    re.IGNORECASE,
)

_USER_MEMORIES_TAG_PATTERN = re.compile(
    r"<\s*/?\s*user_memories\b[^>]*>",
    re.IGNORECASE,
)


def escape_memory_delimiters(text: str) -> str:
    """Neutralize reserved memory-wrapper tags inside formatted content."""
    return _USER_MEMORIES_TAG_PATTERN.sub(
        lambda match: match.group(0).replace("<", "&lt;").replace(">", "&gt;"),
        text,
    )


def get_last_user_message(messages: List[Dict[str, Any]]) -> str | None:
    """Extract the last user message content from a list of messages."""
    for msg in reversed(messages):
        if msg.get("role") != "user":
            continue
        content = msg.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            text_parts: List[str] = []
            for part in content:
                if isinstance(part, str):
                    text_parts.append(part)
                elif isinstance(part, dict) and part.get("type") == "text":
                    text = part.get("text")
                    if isinstance(text, str) and text:
                        text_parts.append(text)
            return " ".join(text_parts) if text_parts else None
    return None


def format_absolute_date(iso_timestamp: str) -> str:
    """Convert an ISO timestamp to its UTC calendar date (YYYY-MM-DD)."""
    try:
        dt = datetime.fromisoformat(iso_timestamp.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return ""
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc)
    return dt.strftime("%Y-%m-%d")


def _field(item: Any, *names: str, default: Any = None) -> Any:
    """Accept alternative field names across raw JSON and SDK response models."""
    if item is None:
        return default
    if isinstance(item, dict):
        for name in names:
            if name in item and item[name] is not None:
                return item[name]
        return default
    for name in names:
        value = getattr(item, name, None)
        if value is not None:
            return value
    return default


def _memory_key(memory: str) -> str:
    """Comparison key that ignores the API's date label on dynamic profile entries."""
    without_prefix = _DYNAMIC_DATE_PREFIX.sub("", memory.strip())
    return " ".join(without_prefix.split()).casefold()


def _memory_text(item: Any) -> str:
    """First non-empty memory field; `_field` alone would stop at an empty `memory`."""
    if isinstance(item, str):
        return item.strip()
    for name in ("memory", "chunk", "content"):
        value = _field(item, name)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def deduplicate_memories(
    static: List[str],
    dynamic: List[str],
    search_results: List[Any],
) -> Dict[str, Union[List[str], List[Any]]]:
    """Deduplicate memories. Priority: static > dynamic > search.

    Args:
        static: List of static memory strings.
        dynamic: List of dynamic memory strings.
        search_results: Search result dicts or pydantic models with a memory field.
    """
    seen: set[str] = set()

    def unique_strings(memories: List[str]) -> List[str]:
        out: List[str] = []
        for m in memories:
            if not isinstance(m, str):
                continue
            key = _memory_key(m)
            if key and key not in seen:
                seen.add(key)
                out.append(m)
        return out

    def unique_search(results: List[Any]) -> List[Any]:
        out: List[Any] = []
        for r in results:
            memory = _memory_text(r)
            key = _memory_key(memory)
            if key and key not in seen:
                seen.add(key)
                out.append(r)
        return out

    return {
        "static": unique_strings(static),
        "dynamic": unique_strings(dynamic),
        "search_results": unique_search(search_results),
    }


def format_memories_to_text(
    memories: Dict[str, Union[List[str], List[Any]]],
    system_prompt: str = "Based on previous conversations, I recall:\n\n",
    include_static: bool = True,
    include_dynamic: bool = True,
    include_search: bool = True,
) -> str:
    """Format deduplicated memories into a text string for injection.

    Search results are labelled with the absolute date (YYYY-MM-DD) from updatedAt,
    so the rendered text does not change as time passes.
    """
    sections = []

    static = memories["static"]
    dynamic = memories["dynamic"]
    search_results = memories["search_results"]

    if include_static and static:
        sections.append("## User Profile (Persistent)")
        sections.append("\n".join(f"- {item}" for item in static))

    if include_dynamic and dynamic:
        sections.append("## Recent Context")
        sections.append("\n".join(f"- {item}" for item in dynamic))

    if include_search and search_results:
        sections.append("## Relevant Memories")
        lines = []
        for item in search_results:
            if isinstance(item, str):
                lines.append(f"- {item}")
                continue

            memory = _memory_text(item)
            updated_at = _field(item, "updatedAt", "updated_at") or _field(
                _field(item, "system"), "updatedAt", "updated_at", default=""
            )
            date = format_absolute_date(updated_at) if updated_at else ""
            if date:
                lines.append(f"- [{date}] {memory}")
            else:
                lines.append(f"- {memory}")
        sections.append("\n".join(lines))

    if not sections:
        return ""

    return f"{system_prompt}\n" + "\n\n".join(sections)
