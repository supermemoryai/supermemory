"""Tests for Supermemory middleware."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from agent_framework import ChatResponse, Message

from supermemory_agent_framework import (
    AgentSupermemory,
    SupermemoryChatMiddleware,
    SupermemoryMiddlewareOptions,
)
from supermemory_agent_framework.middleware import (
    _build_memories_text,
    _get_conversation_content,
    _get_last_user_message,
    _inject_memories,
)


def _make_conn(**kwargs):
    kwargs.setdefault("api_key", "test-key")
    kwargs.setdefault("container_tag", "user-123")
    return AgentSupermemory(**kwargs)


class TestGetLastUserMessage:
    def test_dict_messages(self) -> None:
        messages = [
            {"role": "system", "content": "You are helpful."},
            {"role": "user", "content": "Hello!"},
            {"role": "assistant", "content": "Hi there!"},
            {"role": "user", "content": "How are you?"},
        ]
        assert _get_last_user_message(messages) == "How are you?"

    def test_no_user_message(self) -> None:
        messages = [
            {"role": "system", "content": "You are helpful."},
            {"role": "assistant", "content": "Hi!"},
        ]
        assert _get_last_user_message(messages) == ""

    def test_empty_messages(self) -> None:
        assert _get_last_user_message([]) == ""
        assert _get_last_user_message(None) == ""

    def test_content_parts(self) -> None:
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Hello"},
                    {"type": "text", "text": "world"},
                ],
            }
        ]
        assert _get_last_user_message(messages) == "Hello world"


class TestGetConversationContent:
    def test_basic_conversation(self) -> None:
        messages = [
            {"role": "user", "content": "Hello!"},
            {"role": "assistant", "content": "Hi there!"},
            {"role": "user", "content": "How are you?"},
        ]
        result = _get_conversation_content(messages)
        assert "User: Hello!" in result
        assert "Assistant: Hi there!" in result
        assert "User: How are you?" in result


class TestMiddlewareOptions:
    def test_defaults(self) -> None:
        options = SupermemoryMiddlewareOptions()
        assert options.verbose is False
        assert options.mode == "profile"
        assert options.add_memory == "never"

    def test_custom_options(self) -> None:
        options = SupermemoryMiddlewareOptions(
            verbose=True,
            mode="full",
            add_memory="always",
        )
        assert options.verbose is True
        assert options.mode == "full"
        assert options.add_memory == "always"


class TestMiddlewareConfiguration:
    def test_accepts_connection(self) -> None:
        conn = _make_conn()
        middleware = SupermemoryChatMiddleware(conn)
        assert middleware._container_tag == "user-123"

    def test_uses_connection_client(self) -> None:
        conn = _make_conn()
        middleware = SupermemoryChatMiddleware(conn)
        assert middleware._supermemory_client is conn.client

    def test_conversation_id_from_connection(self) -> None:
        conn = _make_conn(conversation_id="conv-abc")
        middleware = SupermemoryChatMiddleware(conn)
        assert middleware._connection.conversation_id == "conv-abc"
        assert middleware._connection.custom_id == "conversation_conv-abc"

    def test_auto_generated_conversation_id(self) -> None:
        conn = _make_conn()
        middleware = SupermemoryChatMiddleware(conn)
        assert middleware._connection.conversation_id is not None
        assert len(middleware._connection.conversation_id) > 0

    def test_entity_context_from_connection(self) -> None:
        conn = _make_conn(entity_context="User is a Python developer")
        middleware = SupermemoryChatMiddleware(conn)
        assert middleware._connection.entity_context == "User is a Python developer"


class TestMemoryInjection:
    def test_replaces_prior_sdk_context(self) -> None:
        context = SimpleNamespace(
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Be helpful.\n\n"
                        '<supermemory context="user-memories" readonly>\n'
                        "Stale profile fact\n"
                        "</supermemory>"
                    ),
                },
                {"role": "user", "content": "What do you remember?"},
            ]
        )

        _inject_memories(context, "Fresh profile fact")

        content = context.messages[0]["content"]
        assert "Be helpful." in content
        assert "Fresh profile fact" in content
        assert "Stale profile fact" not in content
        assert content.count('<supermemory context="user-memories" readonly>') == 1

    @pytest.mark.asyncio
    async def test_query_mode_keeps_search_fact_also_present_in_profile(self) -> None:
        fact = "User likes machine learning projects"
        client = SimpleNamespace(
            search=AsyncMock(
                return_value=SimpleNamespace(results=[SimpleNamespace(memory=fact)])
            ),
            profile=AsyncMock(
                return_value=SimpleNamespace(
                    profile=SimpleNamespace(static=[fact], dynamic=[]),
                    search_results=SimpleNamespace(
                        results=[SimpleNamespace(memory=fact)]
                    ),
                )
            ),
        )
        logger = Mock()

        memories = await _build_memories_text(
            "user-123", logger, "query", client, "machine learning"
        )

        assert fact in memories
        client.profile.assert_not_awaited()
        client.search.assert_awaited_once_with(
            "user-123", query="machine learning", threshold=0.6, search_mode="memories"
        )


class TestSaveConversation:
    @staticmethod
    def _middleware(add_memory="always"):
        conn = _make_conn()
        client = SimpleNamespace(
            add=AsyncMock(),
            profile=AsyncMock(
                return_value=SimpleNamespace(
                    profile=SimpleNamespace(static=["Likes Rust"], dynamic=[]),
                    search_results=SimpleNamespace(results=[]),
                )
            ),
        )
        conn.client = client
        middleware = SupermemoryChatMiddleware(
            conn, options=SupermemoryMiddlewareOptions(add_memory=add_memory)
        )
        return middleware, client

    @pytest.mark.asyncio
    async def test_saves_user_message_and_assistant_reply(self) -> None:
        middleware, client = self._middleware()
        context = SimpleNamespace(
            messages=[Message("user", ["Remember that I like TypeScript."])],
            result=None,
        )

        async def call_next() -> None:
            context.result = ChatResponse(
                messages=[Message("assistant", ["Got it, noted."])]
            )

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        client.add.assert_awaited_once()
        assert client.add.await_args.kwargs["content"] == (
            "User: Remember that I like TypeScript.\n\nAssistant: Got it, noted."
        )

    @pytest.mark.asyncio
    async def test_does_not_save_when_model_call_fails(self) -> None:
        middleware, client = self._middleware()
        context = SimpleNamespace(messages=[Message("user", ["Hello"])], result=None)

        async def call_next() -> None:
            raise RuntimeError("model failed")

        with pytest.raises(RuntimeError):
            await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        client.add.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_saved_conversation_excludes_injected_memories(self) -> None:
        middleware, client = self._middleware()
        context = SimpleNamespace(
            messages=[
                Message("system", ["Be helpful."]),
                Message("user", ["Hello"]),
            ],
            result=None,
        )

        async def call_next() -> None:
            context.result = ChatResponse(messages=[Message("assistant", ["Hi"])])

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        content = client.add.await_args.kwargs["content"]
        assert "Likes Rust" not in content
        assert content.endswith("User: Hello\n\nAssistant: Hi")

    @pytest.mark.asyncio
    async def test_streaming_saves_once_the_stream_is_consumed(self) -> None:
        middleware, client = self._middleware()
        hooks = []
        result = SimpleNamespace(with_result_hook=hooks.append)
        context = SimpleNamespace(messages=[Message("user", ["Hello"])], result=None)

        async def call_next() -> None:
            context.result = result

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()
        client.add.assert_not_awaited()

        final = ChatResponse(messages=[Message("assistant", ["Hi"])])
        assert hooks[0](final) is final
        await middleware.wait_for_background_tasks()

        assert client.add.await_args.kwargs["content"] == (
            "User: Hello\n\nAssistant: Hi"
        )
