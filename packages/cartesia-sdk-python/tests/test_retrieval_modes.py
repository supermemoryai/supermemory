"""Regression tests for retrieval modes and partial recall failures."""

from __future__ import annotations

import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from supermemory_cartesia import agent as agent_module
from supermemory_cartesia.agent import SupermemoryCartesiaAgent
from supermemory_cartesia.exceptions import MemoryRetrievalError


def _make_agent(mode: str = "full") -> SupermemoryCartesiaAgent:
    return SupermemoryCartesiaAgent(
        agent=SimpleNamespace(),
        api_key="mock_key",
        namespace="user-123",
        custom_id="conversation-456",
        config=SupermemoryCartesiaAgent.MemoryConfig(mode=mode),  # type: ignore[arg-type]
    )


def _profile_response(static: list[str] | None = None, dynamic: list[str] | None = None):
    return SimpleNamespace(
        profile=SimpleNamespace(
            static=[SimpleNamespace(memory=m) for m in (static or [])],
            dynamic=[SimpleNamespace(memory=m) for m in (dynamic or [])],
        )
    )


def _search_response(memories: list[str]):
    return SimpleNamespace(results=[SimpleNamespace(memory=m) for m in memories])


class TestSupermemoryCartesiaRetrievalModes(unittest.IsolatedAsyncioTestCase):
    async def test_query_mode_skips_profile_request(self) -> None:
        agent = _make_agent(mode="query")
        client = SimpleNamespace(
            profile=AsyncMock(side_effect=AssertionError("profile should not be called")),
            search=AsyncMock(return_value=_search_response(["Lives in Tokyo"])),
        )
        agent._supermemory_client = client

        result = await agent._retrieve_memories("Where do I live?")

        client.profile.assert_not_awaited()
        client.search.assert_awaited_once_with(
            "user-123",
            query="Where do I live?",
            search_mode="memories",
            limit=10,
            threshold=0.1,
        )
        self.assertEqual(result["profile"], {"static": [], "dynamic": []})
        self.assertEqual(len(result["search_results"]), 1)

    async def test_query_mode_enriches_turn_without_calling_profile(self) -> None:
        agent = _make_agent(mode="query")
        client = SimpleNamespace(
            profile=AsyncMock(side_effect=RuntimeError("profile endpoint unavailable")),
            search=AsyncMock(return_value=_search_response(["Prefers aisle seats"])),
        )
        agent._supermemory_client = client

        event = SimpleNamespace(content="Book me a flight", event_id="evt-1")
        _, memory_context = await agent._enrich_event_with_memories(event)

        client.profile.assert_not_awaited()
        client.search.assert_awaited_once()
        self.assertIsNotNone(memory_context)
        assert memory_context is not None
        self.assertIn("Prefers aisle seats", memory_context)

    async def test_query_mode_with_blank_query_makes_no_requests(self) -> None:
        agent = _make_agent(mode="query")
        client = SimpleNamespace(
            profile=AsyncMock(),
            search=AsyncMock(),
        )
        agent._supermemory_client = client

        result = await agent._retrieve_memories("   ")

        client.profile.assert_not_awaited()
        client.search.assert_not_awaited()
        self.assertEqual(
            result,
            {"profile": {"static": [], "dynamic": []}, "search_results": []},
        )

    async def test_profile_mode_skips_search_request(self) -> None:
        agent = _make_agent(mode="profile")
        client = SimpleNamespace(
            profile=AsyncMock(return_value=_profile_response(static=["Speaks Japanese"])),
            search=AsyncMock(side_effect=AssertionError("search should not be called")),
        )
        agent._supermemory_client = client

        result = await agent._retrieve_memories("Tell me about myself")

        client.profile.assert_awaited_once_with("user-123")
        client.search.assert_not_awaited()
        self.assertEqual(result["profile"]["static"], ["Speaks Japanese"])
        self.assertEqual(result["search_results"], [])

    async def test_full_mode_keeps_search_results_when_profile_fails(self) -> None:
        agent = _make_agent(mode="full")
        client = SimpleNamespace(
            profile=AsyncMock(side_effect=RuntimeError("profile 503")),
            search=AsyncMock(return_value=_search_response(["Allergic to peanuts"])),
        )
        agent._supermemory_client = client

        event = SimpleNamespace(content="What can I eat?", event_id="evt-2")
        _, memory_context = await agent._enrich_event_with_memories(event)

        client.profile.assert_awaited_once_with("user-123")
        client.search.assert_awaited_once()
        self.assertIsNotNone(memory_context)
        assert memory_context is not None
        self.assertIn("Allergic to peanuts", memory_context)

    async def test_full_mode_keeps_profile_when_search_fails(self) -> None:
        agent = _make_agent(mode="full")
        client = SimpleNamespace(
            profile=AsyncMock(return_value=_profile_response(static=["Works at Acme"])),
            search=AsyncMock(side_effect=RuntimeError("search 503")),
        )
        agent._supermemory_client = client

        event = SimpleNamespace(content="Where do I work?", event_id="evt-3")
        _, memory_context = await agent._enrich_event_with_memories(event)

        client.profile.assert_awaited_once_with("user-123")
        client.search.assert_awaited_once()
        self.assertIsNotNone(memory_context)
        assert memory_context is not None
        self.assertIn("Works at Acme", memory_context)

    async def test_full_mode_keeps_fast_result_when_other_request_times_out(self) -> None:
        agent = _make_agent(mode="full")

        async def slow_profile(_namespace: str):
            await asyncio.sleep(5)
            return _profile_response(static=["Too late"])

        client = SimpleNamespace(
            profile=AsyncMock(side_effect=slow_profile),
            search=AsyncMock(return_value=_search_response(["Fast search match"])),
        )
        agent._supermemory_client = client

        with patch.object(agent_module, "RECALL_TIMEOUT_SECONDS", 0.05):
            result = await agent._retrieve_memories("Quick question")

        self.assertEqual(result["profile"], {"static": [], "dynamic": []})
        self.assertEqual(len(result["search_results"]), 1)
        self.assertEqual(result["search_results"][0].memory, "Fast search match")

    async def test_raises_memory_retrieval_error_when_all_requests_fail(self) -> None:
        agent = _make_agent(mode="full")
        client = SimpleNamespace(
            profile=AsyncMock(side_effect=RuntimeError("profile down")),
            search=AsyncMock(side_effect=RuntimeError("search down")),
        )
        agent._supermemory_client = client

        with self.assertRaises(MemoryRetrievalError):
            await agent._retrieve_memories("Hello")

    async def test_raises_memory_retrieval_error_when_all_requests_time_out(self) -> None:
        agent = _make_agent(mode="query")

        async def slow_search(*_args, **_kwargs):
            await asyncio.sleep(5)
            return _search_response(["Too late"])

        client = SimpleNamespace(
            profile=AsyncMock(),
            search=AsyncMock(side_effect=slow_search),
        )
        agent._supermemory_client = client

        with patch.object(agent_module, "RECALL_TIMEOUT_SECONDS", 0.05):
            with self.assertRaises(MemoryRetrievalError):
                await agent._retrieve_memories("Hello")

    async def test_propagates_cancelled_error(self) -> None:
        agent = _make_agent(mode="full")
        client = SimpleNamespace(
            profile=AsyncMock(side_effect=asyncio.CancelledError()),
            search=AsyncMock(return_value=_search_response(["Ignored"])),
        )
        agent._supermemory_client = client

        with self.assertRaises(asyncio.CancelledError):
            await agent._retrieve_memories("Hello")


if __name__ == "__main__":
    unittest.main()
