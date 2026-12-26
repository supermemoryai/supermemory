"""Namespace mapping for user identifiers in Cartesia."""

from __future__ import annotations

import re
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

from supermemory_cartesia.agent import SupermemoryCartesiaAgent
from supermemory_cartesia.exceptions import ConfigurationError
from supermemory_cartesia.identifiers import to_identifier

_VALID_NAMESPACE = re.compile(r"[a-zA-Z0-9_:-]{1,100}")


class TestToIdentifier(unittest.TestCase):
    def test_valid_identifier_is_unchanged(self) -> None:
        self.assertEqual(to_identifier("user_123:abc-def"), "user_123:abc-def")

    def test_email_and_phone_are_sanitized_stably(self) -> None:
        email = to_identifier("user@example.com")
        self.assertEqual(email, to_identifier("user@example.com"))
        self.assertRegex(email, _VALID_NAMESPACE)
        self.assertNotEqual(email, "user@example.com")

        phone = to_identifier("+15551234567")
        self.assertRegex(phone, _VALID_NAMESPACE)
        self.assertNotEqual(phone, "+15551234567")

    def test_sanitized_values_do_not_collide(self) -> None:
        self.assertNotEqual(to_identifier("a/b"), to_identifier("a_b"))
        self.assertNotEqual(to_identifier("a/b"), to_identifier("a b"))

    def test_long_identifier_is_truncated_to_100_characters(self) -> None:
        mapped = to_identifier("a" * 200)
        self.assertEqual(len(mapped), 100)
        self.assertRegex(mapped, _VALID_NAMESPACE)
        self.assertEqual(mapped, to_identifier("a" * 200))

    def test_blank_identifier_is_rejected(self) -> None:
        for value in ("", "   "):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    to_identifier(value)


class TestSupermemoryCartesiaNamespaceMapping(unittest.IsolatedAsyncioTestCase):
    def test_sanitizes_namespace(self) -> None:
        wrapper = SupermemoryCartesiaAgent(
            agent=SimpleNamespace(),
            api_key="mock_key",
            namespace="user@example.com",
            custom_id="conversation-456",
        )
        mapped = to_identifier("user@example.com")
        self.assertEqual(wrapper.namespace, mapped)
        self.assertEqual(wrapper.container_tag, mapped)

    def test_sanitizes_deprecated_container_tag_alias(self) -> None:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            wrapper = SupermemoryCartesiaAgent(
                agent=SimpleNamespace(),
                api_key="mock_key",
                container_tag="user@example.com",
                custom_id="conversation-456",
            )
        self.assertEqual(wrapper.namespace, to_identifier("user@example.com"))

    def test_blank_namespace_raises_configuration_error(self) -> None:
        for value in ("", "   "):
            with self.subTest(value=value):
                with self.assertRaises(ConfigurationError):
                    SupermemoryCartesiaAgent(
                        agent=SimpleNamespace(),
                        api_key="mock_key",
                        namespace=value,
                        custom_id="conversation-456",
                    )

    async def test_api_calls_use_mapped_namespace(self) -> None:
        wrapper = SupermemoryCartesiaAgent(
            agent=SimpleNamespace(),
            api_key="mock_key",
            namespace="user@example.com",
            custom_id="conversation-456",
        )
        mapped = to_identifier("user@example.com")
        profile = AsyncMock(return_value=SimpleNamespace(profile={"static": [], "dynamic": []}))
        search = AsyncMock(return_value=SimpleNamespace(results=[]))
        add = AsyncMock(return_value=SimpleNamespace(id="doc-1"))
        wrapper._supermemory_client = SimpleNamespace(profile=profile, search=search, add=add)

        await wrapper._retrieve_memories("hello")
        await wrapper._store_messages([{"role": "user", "content": "hello"}])

        profile.assert_awaited_once_with(mapped)
        search.assert_awaited_once()
        self.assertEqual(search.await_args.args[0], mapped)
        add.assert_awaited_once()
        self.assertEqual(add.await_args.args[0], mapped)
