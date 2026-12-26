"""Namespace mapping for user identifiers in the OpenAI SDK integration."""

import asyncio
import os
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from openai import OpenAI

from supermemory_openai import OpenAIMiddlewareOptions, SupermemoryTools
from supermemory_openai.exceptions import SupermemoryConfigurationError
from supermemory_openai.identifiers import to_identifier
from supermemory_openai.middleware import SupermemoryOpenAIWrapper

_VALID_NAMESPACE = re.compile(r"[a-zA-Z0-9_:-]{1,100}")


class TestToIdentifier:
    def test_valid_identifier_is_unchanged(self):
        assert to_identifier("user_123:abc-def") == "user_123:abc-def"

    def test_email_and_phone_are_sanitized_stably(self):
        email = to_identifier("user@example.com")
        assert email == to_identifier("user@example.com")
        assert _VALID_NAMESPACE.fullmatch(email)
        assert email != "user@example.com"

        phone = to_identifier("+15551234567")
        assert _VALID_NAMESPACE.fullmatch(phone)
        assert phone != "+15551234567"

    def test_sanitized_values_do_not_collide(self):
        assert to_identifier("a/b") != to_identifier("a_b")
        assert to_identifier("a/b") != to_identifier("a b")

    def test_long_identifier_is_truncated_to_100_characters(self):
        mapped = to_identifier("a" * 200)
        assert len(mapped) == 100
        assert _VALID_NAMESPACE.fullmatch(mapped)
        assert mapped == to_identifier("a" * 200)

    def test_blank_identifier_is_rejected(self):
        for value in ("", "   "):
            with pytest.raises(ValueError):
                to_identifier(value)


@pytest.fixture(autouse=True)
def reset_alias_warning(monkeypatch):
    from supermemory_openai import middleware, tools

    monkeypatch.setattr(middleware, "_container_tag_warned", False)
    monkeypatch.setattr(tools, "_warned_aliases", set())


class TestOpenAINamespaceMapping:
    def test_tools_sanitize_namespace_and_use_it_for_api_calls(self):
        tools = SupermemoryTools("test-key", {"namespace": "user@example.com"})
        mapped = to_identifier("user@example.com")
        assert tools.namespace == mapped
        assert tools.container_tags == [mapped]

        tools.client.add = AsyncMock(
            return_value=SimpleNamespace(
                id="doc_123",
                status="queued",
                model_dump=lambda: {"id": "doc_123", "status": "queued"},
            )
        )

        result = asyncio.run(tools.add_memory("User likes tea"))

        assert result["success"] is True
        tools.client.add.assert_awaited_once_with(
            mapped,
            content="User likes tea",
            dreaming="instant",
        )

    def test_deprecated_tools_aliases_are_sanitized(self):
        with pytest.warns(DeprecationWarning):
            tags = SupermemoryTools("test-key", {"container_tags": ["user@example.com"]})
        assert tags.namespace == to_identifier("user@example.com")

        with pytest.warns(DeprecationWarning):
            project = SupermemoryTools("test-key", {"project_id": "user@example.com"})
        assert project.namespace == to_identifier("sm_project_user@example.com")

    def test_tools_reject_blank_namespace(self):
        with pytest.raises(SupermemoryConfigurationError):
            SupermemoryTools("test-key", {"namespace": "   "})

    def test_middleware_sanitizes_namespace_and_wrapper_uses_it(self):
        client = Mock(spec=OpenAI)
        client.chat = Mock()
        client.chat.completions = Mock()
        with patch.dict(os.environ, {"SUPERMEMORY_API_KEY": "test-key"}):
            options = OpenAIMiddlewareOptions(
                namespace="user@example.com", custom_id="conversation-456"
            )
            wrapped = SupermemoryOpenAIWrapper(client, options)
        mapped = to_identifier("user@example.com")
        assert options.namespace == mapped
        assert wrapped._namespace == mapped

    def test_middleware_sanitizes_deprecated_container_tag(self):
        with pytest.warns(DeprecationWarning):
            options = OpenAIMiddlewareOptions(
                container_tag="user@example.com", custom_id="conversation-456"
            )
        assert options.namespace == to_identifier("user@example.com")

    def test_middleware_rejects_blank_namespace(self):
        with pytest.raises(SupermemoryConfigurationError):
            OpenAIMiddlewareOptions(namespace="   ", custom_id="conversation-456")
