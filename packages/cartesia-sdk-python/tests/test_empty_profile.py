from __future__ import annotations

import sys
import types
import unittest
import warnings
from types import SimpleNamespace
from unittest.mock import AsyncMock


def _install_test_stubs() -> None:
    if "loguru" not in sys.modules:
        loguru_module = types.ModuleType("loguru")

        class _Logger:
            def info(self, *_args, **_kwargs):
                return None

            def warning(self, *_args, **_kwargs):
                return None

            def error(self, *_args, **_kwargs):
                return None

        loguru_module.logger = _Logger()
        sys.modules["loguru"] = loguru_module

    if "pydantic" not in sys.modules:
        pydantic_module = types.ModuleType("pydantic")

        class BaseModel:
            def __init__(self, **kwargs):
                for key, value in kwargs.items():
                    setattr(self, key, value)

        def Field(*, default=None, **_kwargs):
            return default

        pydantic_module.BaseModel = BaseModel
        pydantic_module.Field = Field
        sys.modules["pydantic"] = pydantic_module


_install_test_stubs()

from supermemory_cartesia import agent as agent_module
from supermemory_cartesia.agent import SupermemoryCartesiaAgent
from supermemory_cartesia.exceptions import ConfigurationError


class _MockSupermemoryClient:
    def __init__(self, response, search_response=None):
        self.profile = AsyncMock(return_value=response)
        self.search = AsyncMock(return_value=search_response)


class TestSupermemoryCartesiaNullProfile(unittest.IsolatedAsyncioTestCase):
    async def test_retrieve_memories_handles_null_profile(self) -> None:
        agent = SupermemoryCartesiaAgent(
            agent=SimpleNamespace(),
            api_key="mock_key",
            namespace="user-123",
            custom_id="conversation-456",
        )

        response = SimpleNamespace(profile=None)
        agent._supermemory_client = _MockSupermemoryClient(response)

        result = await agent._retrieve_memories("Hello world")

        self.assertEqual(
            result,
            {
                "profile": {"static": [], "dynamic": []},
                "search_results": [],
            },
        )

    def test_query_mode_keeps_search_fact_also_present_in_profile(self) -> None:
        fact = "User likes machine learning projects"
        agent = SupermemoryCartesiaAgent(
            agent=SimpleNamespace(),
            api_key="mock_key",
            namespace="user-123",
            custom_id="conversation-456",
            config=SupermemoryCartesiaAgent.MemoryConfig(mode="query"),
        )

        context = agent._build_memory_message(
            {
                "profile": {"static": [fact], "dynamic": []},
                "search_results": [SimpleNamespace(memory=fact)],
            }
        )

        self.assertIsNotNone(context)
        self.assertIn(fact, context)

    async def test_process_does_not_retry_agent_after_output(self) -> None:
        class UserTurnEnded:
            pass

        class FailingAfterOutputAgent:
            def __init__(self) -> None:
                self.calls = 0

            async def process(self, _env, _event, **_kwargs):
                self.calls += 1
                yield "partial"
                raise RuntimeError("agent failed after output")

        wrapped_agent = FailingAfterOutputAgent()
        agent = SupermemoryCartesiaAgent(
            agent=wrapped_agent,
            api_key="mock_key",
            namespace="user-123",
            custom_id="conversation-456",
            add_memory="never",
        )
        event = UserTurnEnded()
        agent._enrich_event_with_memories = AsyncMock(return_value=(event, None))

        outputs = []
        with self.assertRaisesRegex(RuntimeError, "agent failed after output"):
            async for output in agent.process(None, event):
                outputs.append(output)

        self.assertEqual(outputs, ["partial"])
        self.assertEqual(wrapped_agent.calls, 1)


class TestSupermemoryCartesiaNamespace(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        agent_module._container_tag_warned = False
        agent_module._container_tags_warned = False

    def _agent(self, **kwargs):
        return SupermemoryCartesiaAgent(
            agent=SimpleNamespace(), api_key="mock_key", custom_id="conversation-456", **kwargs
        )

    async def test_v5_calls_use_namespace(self) -> None:
        agent = self._agent(namespace="user-123")
        profile = SimpleNamespace(
            profile=SimpleNamespace(static=[SimpleNamespace(memory="Likes tea")], dynamic=[])
        )
        search = SimpleNamespace(results=[SimpleNamespace(memory="Lives in Paris")])
        client = _MockSupermemoryClient(profile, search)
        client.add = AsyncMock()
        agent._supermemory_client = client

        result = await agent._retrieve_memories("Where do I live?")
        await agent._store_messages([{"role": "user", "content": "Hi"}])

        client.profile.assert_awaited_once_with("user-123")
        client.search.assert_awaited_once_with(
            "user-123",
            query="Where do I live?",
            search_mode="memories",
            limit=10,
            threshold=0.1,
        )
        client.add.assert_awaited_once_with(
            "user-123",
            content="User: Hi",
            id="conversation-456",
            metadata={"platform": "cartesia"},
        )
        self.assertEqual(result["profile"]["static"], ["Likes tea"])
        self.assertEqual(len(result["search_results"]), 1)

    def test_container_tag_alias_warns_once(self) -> None:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            first = self._agent(container_tag="user-123")
            second = self._agent(container_tag="user-123", namespace="user-123")

        self.assertEqual(first.namespace, "user-123")
        self.assertEqual(second.container_tag, "user-123")
        deprecations = [w for w in caught if issubclass(w.category, DeprecationWarning)]
        self.assertEqual(len(deprecations), 1)
        self.assertIn("container_tag is deprecated, use namespace", str(deprecations[0].message))

    def test_conflicting_namespace_and_container_tag_raise(self) -> None:
        with self.assertRaises(ConfigurationError):
            self._agent(namespace="user-123", container_tag="user-456")

    def test_missing_namespace_raises(self) -> None:
        with self.assertRaises(ConfigurationError):
            self._agent()

    def test_container_tags_warns_and_keeps_primary_namespace(self) -> None:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            agent = self._agent(namespace="user-123", container_tags=["org-acme"])

        self.assertEqual(agent.namespace, "user-123")
        self.assertEqual(len([w for w in caught if "container_tags" in str(w.message)]), 1)


if __name__ == "__main__":
    unittest.main()
