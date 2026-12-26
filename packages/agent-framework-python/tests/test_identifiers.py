"""Namespace mapping for user identifiers in the Agent Framework integration."""

import json
import re
import warnings
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from supermemory_agent_framework import (
    AgentSupermemory,
    SupermemoryChatMiddleware,
    SupermemoryConfigurationError,
    SupermemoryTools,
)
from supermemory_agent_framework.identifiers import to_identifier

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


class TestAgentFrameworkNamespaceMapping:
    @pytest.mark.asyncio
    async def test_connection_sanitizes_namespace_and_tools_use_it(self):
        conn = AgentSupermemory(api_key="test-key", namespace="user@example.com")
        mapped = to_identifier("user@example.com")
        assert conn.namespace == mapped
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            assert conn.container_tag == mapped

        conn.client.add = AsyncMock(
            return_value=SimpleNamespace(model_dump=lambda: {"id": "doc_1"})
        )
        tools = SupermemoryTools(conn)
        result = json.loads(await tools.add_memory("User likes tea"))

        assert result["success"] is True
        conn.client.add.assert_awaited_once_with(
            mapped, content="User likes tea", id=conn.custom_id
        )
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            middleware = SupermemoryChatMiddleware(conn)
        assert middleware._container_tag == mapped

    def test_deprecated_container_tag_alias_is_sanitized(self):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            conn = AgentSupermemory(api_key="test-key", container_tag="user@example.com")
            assert conn.namespace == to_identifier("user@example.com")

            other = AgentSupermemory(api_key="test-key")
            other.container_tag = "user@example.com"
            assert other.namespace == to_identifier("user@example.com")

    def test_blank_namespace_raises_configuration_error(self):
        with pytest.raises(SupermemoryConfigurationError):
            AgentSupermemory(api_key="test-key", namespace="   ")

        conn = AgentSupermemory(api_key="test-key")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            with pytest.raises(SupermemoryConfigurationError):
                conn.container_tag = "   "
