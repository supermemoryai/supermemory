"""Tests for Supermemory tools."""

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from supermemory_agent_framework import AgentSupermemory, SupermemoryTools


def _make_conn(**kwargs):
    kwargs.setdefault("api_key", "test-key")
    kwargs.setdefault("container_tag", "msft_agent_chat")
    return AgentSupermemory(**kwargs)


class TestSupermemoryTools:
    def test_create_tools_instance(self) -> None:
        conn = _make_conn()
        tools = SupermemoryTools(conn)
        assert tools._connection.container_tag == "msft_agent_chat"

    def test_create_tools_with_custom_tag(self) -> None:
        conn = _make_conn(container_tag="custom-tag")
        tools = SupermemoryTools(conn)
        assert tools._connection.container_tag == "custom-tag"

    def test_get_tools_returns_list(self) -> None:
        conn = _make_conn()
        tools = SupermemoryTools(conn)
        result = tools.get_tools()
        assert isinstance(result, list)
        assert len(result) == 3

    def test_get_tools_names(self) -> None:
        conn = _make_conn()
        tools = SupermemoryTools(conn)
        result = tools.get_tools()
        names = [t.name for t in result]
        assert "search_memories" in names
        assert "add_memory" in names
        assert "get_profile" in names

    def test_uses_connection_client(self) -> None:
        conn = _make_conn()
        tools = SupermemoryTools(conn)
        assert tools._client is conn.client

    def test_shares_custom_id_with_connection(self) -> None:
        conn = _make_conn(conversation_id="conv-123")
        tools = SupermemoryTools(conn)
        assert tools._connection.custom_id == "conversation_conv-123"

    @pytest.mark.asyncio
    async def test_get_profile_skips_search_for_blank_query(self) -> None:
        conn = _make_conn()
        conn.client = SimpleNamespace(
            profile=AsyncMock(
                return_value=SimpleNamespace(
                    profile=SimpleNamespace(static=[], dynamic=[], buckets={})
                )
            ),
            search=AsyncMock(),
        )
        tools = SupermemoryTools(conn)

        payload = json.loads(await tools.get_profile(query="   \n\t "))
        assert payload["success"] is True
        assert payload["search_results"] is None
        conn.client.profile.assert_awaited_once_with("msft_agent_chat")
        conn.client.search.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_get_profile_strips_padded_query(self) -> None:
        conn = _make_conn()
        conn.client = SimpleNamespace(
            profile=AsyncMock(
                return_value=SimpleNamespace(
                    profile=SimpleNamespace(static=[], dynamic=[], buckets={})
                )
            ),
            search=AsyncMock(return_value=SimpleNamespace(results=[], search_time=1)),
        )
        tools = SupermemoryTools(conn)

        payload = json.loads(await tools.get_profile(query="  favorite drink  "))
        assert payload["success"] is True
        assert payload["search_results"] is not None
        conn.client.search.assert_awaited_once_with(
            "msft_agent_chat",
            query="favorite drink",
            threshold=0.6,
            search_mode="memories",
        )
