"""Regression tests: the final assistant reply is stored when a call ends."""

from __future__ import annotations

import sys
import types
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock


def _install_test_stubs() -> None:
    if "loguru" not in sys.modules:
        loguru_module = types.ModuleType("loguru")

        class _Logger:
            def info(self, *_args, **_kwargs):
                return None

            def debug(self, *_args, **_kwargs):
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

from supermemory_cartesia.agent import SupermemoryCartesiaAgent


class _RecordingAgent:
    def __init__(self) -> None:
        self.events: list[object] = []

    async def process(self, env, event):
        self.events.append(event)
        yield "forwarded"


def _wrap(inner: _RecordingAgent) -> SupermemoryCartesiaAgent:
    return SupermemoryCartesiaAgent(
        agent=inner,
        api_key="mock_key",
        container_tag="user-123",
        custom_id="conversation-456",
    )


def _call_ended(history: list) -> object:
    event = type("CallEnded", (), {})()
    event.history = history
    return event


def _history() -> list:
    return [
        SimpleNamespace(type="UserTextSent", content="What's the weather?"),
        SimpleNamespace(type="AgentTextSent", content="It's sunny today!"),
        SimpleNamespace(type="AgentTextSent", content="Goodbye! Enjoy your dinner."),
    ]


class TestCallEndedFlush(unittest.IsolatedAsyncioTestCase):
    async def test_final_reply_is_stored_and_event_forwarded(self) -> None:
        inner = _RecordingAgent()
        wrapper = _wrap(inner)
        store = AsyncMock()
        wrapper._supermemory_client = SimpleNamespace(add=store)
        history = _history()
        wrapper._history_cursor = wrapper._extract_conversation_from_history(history[:-1])
        event = _call_ended(history)

        outputs = [output async for output in wrapper.process(None, event)]

        self.assertEqual(outputs, ["forwarded"])
        self.assertEqual(inner.events, [event])
        store.assert_awaited_once()
        self.assertEqual(
            store.await_args.kwargs["content"],
            "Assistant: Goodbye! Enjoy your dinner.",
        )
        self.assertEqual(store.await_args.kwargs["custom_id"], "conversation-456")

    async def test_repeated_call_ended_history_is_not_stored_twice(self) -> None:
        inner = _RecordingAgent()
        wrapper = _wrap(inner)
        store = AsyncMock()
        wrapper._supermemory_client = SimpleNamespace(add=store)
        event = _call_ended(_history())

        for _ in range(2):
            _ = [output async for output in wrapper.process(None, event)]

        self.assertEqual(store.await_count, 1)
        self.assertEqual(inner.events, [event, event])


if __name__ == "__main__":
    unittest.main()
