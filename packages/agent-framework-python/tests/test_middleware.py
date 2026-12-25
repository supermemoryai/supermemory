"""Tests for Supermemory middleware."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from agent_framework import ChatResponse, ChatResponseUpdate, Content, Message

try:  # ResponseStream only exists on newer agent-framework-core releases.
    from agent_framework import ResponseStream
except ImportError:  # pragma: no cover - depends on the installed framework version
    ResponseStream = None  # type: ignore[assignment]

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


class _FakeSupermemoryClient:
    """Minimal Supermemory client that records what the middleware stores."""

    def __init__(self, static=None, dynamic=None):
        self.added: list[dict] = []
        self._static = list(static or [])
        self._dynamic = list(dynamic or [])

    async def profile(self, namespace):
        return SimpleNamespace(
            profile=SimpleNamespace(static=self._static, dynamic=self._dynamic),
            search_results=SimpleNamespace(results=[]),
        )

    async def search(self, namespace, **kwargs):
        return SimpleNamespace(results=[])

    async def add(self, namespace, content=None, id=None, **kwargs):
        self.added.append({"namespace": namespace, "content": content, "id": id})
        return SimpleNamespace(id="doc-1")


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


class TestConversationStorage:
    """The middleware must store the finished turn, not the request alone."""

    def _middleware(self, client, **options):
        conn = _make_conn()
        conn.client = client
        return SupermemoryChatMiddleware(
            conn,
            options=SupermemoryMiddlewareOptions(**options),
        )

    @pytest.mark.asyncio
    async def test_stores_the_assistant_reply(self):
        client = _FakeSupermemoryClient()
        middleware = self._middleware(client, add_memory="always")
        context = SimpleNamespace(
            messages=[Message("user", ["Remember that I like TypeScript."])],
            stream=False,
            result=None,
        )

        async def call_next():
            context.result = ChatResponse(
                messages=[
                    Message(
                        "assistant",
                        ["Got it - I will remember that you like TypeScript."],
                    )
                ]
            )

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        assert len(client.added) == 1
        content = client.added[0]["content"]
        assert "User: Remember that I like TypeScript." in content
        assert (
            "Assistant: Got it - I will remember that you like TypeScript." in content
        )

    @pytest.mark.asyncio
    async def test_does_not_store_when_the_model_call_fails(self):
        client = _FakeSupermemoryClient()
        middleware = self._middleware(client, add_memory="always")
        context = SimpleNamespace(
            messages=[Message("user", ["Remember that I like TypeScript."])],
            stream=False,
            result=None,
        )

        async def call_next():
            raise RuntimeError("model unavailable")

        with pytest.raises(RuntimeError):
            await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        assert client.added == []

    @pytest.mark.asyncio
    async def test_stored_conversation_excludes_injected_memories(self):
        client = _FakeSupermemoryClient(static=["User prefers TypeScript"])
        middleware = self._middleware(client, add_memory="always")
        context = SimpleNamespace(
            messages=[Message("user", ["What do you remember about my project?"])],
            stream=False,
            result=None,
        )

        async def call_next():
            context.result = ChatResponse(
                messages=[Message("assistant", ["You prefer TypeScript."])]
            )

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        content = client.added[0]["content"]
        assert "<supermemory" not in content
        assert "User prefers TypeScript" not in content
        assert "User: What do you remember about my project?" in content

    @pytest.mark.asyncio
    @pytest.mark.skipif(
        ResponseStream is None,
        reason="streaming responses require a newer agent-framework-core",
    )
    async def test_stores_streamed_reply_once_the_stream_is_consumed(self):
        client = _FakeSupermemoryClient()
        middleware = self._middleware(client, add_memory="always")

        async def updates():
            yield ChatResponseUpdate(
                contents=[Content.from_text("Got it - I will remember that.")],
                role="assistant",
            )

        stream = ResponseStream(updates(), finalizer=ChatResponse.from_updates)
        context = SimpleNamespace(
            messages=[Message("user", ["Remember that I like TypeScript."])],
            stream=True,
            result=None,
            stream_result_hooks=[],
        )

        async def call_next():
            context.result = stream

        await middleware.process(context, call_next)

        # The Agent Framework attaches result hooks once the chain unwinds.
        for hook in reversed(context.stream_result_hooks):
            stream.with_result_hook(hook)

        assert client.added == []

        await stream.get_final_response()
        await middleware.wait_for_background_tasks()

        assert len(client.added) == 1
        content = client.added[0]["content"]
        assert "User: Remember that I like TypeScript." in content
        assert "Assistant: Got it - I will remember that." in content

    @pytest.mark.asyncio
    async def test_add_memory_never_does_not_store(self):
        client = _FakeSupermemoryClient()
        middleware = self._middleware(client, add_memory="never")
        context = SimpleNamespace(
            messages=[Message("user", ["Remember that I like TypeScript."])],
            stream=False,
            result=None,
        )

        async def call_next():
            context.result = ChatResponse(
                messages=[Message("assistant", ["Got it - I will remember that."])]
            )

        await middleware.process(context, call_next)
        await middleware.wait_for_background_tasks()

        assert client.added == []
