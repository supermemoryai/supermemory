"""Offline checks for pagination at the OpenAI tool dispatch boundary."""

import json
from unittest.mock import AsyncMock

import pytest
from openai.types.chat import ChatCompletionMessageToolCall

from supermemory_openai import SupermemoryTools


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name, args, valid",
    [
        ("document_list", {"page": 0}, False),
        ("document_list", {"page": True}, False),
        ("document_list", {"limit": "10"}, False),
        ("document_list", {"limit": 101}, False),
        ("document_list", {"limit": 1.5}, False),
        ("document_list", {"limit": None}, False),
        ("document_list", {}, True),
        ("document_list", {"page": 2.0}, True),
        ("document_list", {"limit": 1, "page": 101}, True),
        ("document_list", {"limit": 100, "page": 1}, True),
        ("search_memories", {"information_to_get": "tea", "limit": 0}, False),
        ("search_memories", {"information_to_get": "tea", "limit": 101}, False),
        ("search_memories", {"information_to_get": "tea", "limit": 100}, True),
    ],
)
async def test_tool_pagination(name, args, valid, monkeypatch):
    tools = SupermemoryTools("test-key", {"namespace": "unit-ns"})
    handler = AsyncMock(return_value={"success": True})
    monkeypatch.setattr(tools, name, handler)
    call = ChatCompletionMessageToolCall(
        id="call_1",
        type="function",
        function={"name": name, "arguments": json.dumps(args)},
    )

    result = json.loads(await tools.execute_tool_call(call))

    if valid:
        handler.assert_awaited_once_with(**args)
        assert all(
            type(v) is int
            for k, v in handler.await_args.kwargs.items()
            if k in ("page", "limit")
        )
        assert result == {"success": True}
    else:
        handler.assert_not_awaited()
        assert result == {"success": False, "error": "Invalid tool arguments"}
