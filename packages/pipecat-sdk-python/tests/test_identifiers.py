"""Namespace mapping for user identifiers in Pipecat."""

import re
import unittest

import httpx
from supermemory import AsyncSupermemory

from supermemory_pipecat import ConfigurationError, SupermemoryPipecatService
from supermemory_pipecat.identifiers import to_identifier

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


class TestSupermemoryPipecatNamespaceMapping(unittest.IsolatedAsyncioTestCase):
    def test_sanitizes_user_id(self) -> None:
        service = SupermemoryPipecatService(
            api_key="mock_key",
            user_id="user@example.com",
        )
        mapped = to_identifier("user@example.com")
        self.assertEqual(service.user_id, mapped)
        self.assertEqual(service.namespace, mapped)

    def test_blank_user_id_raises_configuration_error(self) -> None:
        for value in ("", "   "):
            with self.subTest(value=value):
                with self.assertRaises(ConfigurationError):
                    SupermemoryPipecatService(api_key="mock_key", user_id=value)

    async def test_requests_use_mapped_namespace(self) -> None:
        paths = []

        def respond(request):
            paths.append(request.url.path)
            if request.url.path.endswith("/profile"):
                payload = {"profile": {"static": [], "dynamic": []}}
            elif request.url.path.endswith("/search"):
                payload = {"results": []}
            else:
                payload = {"id": "conversation-456"}
            return httpx.Response(200, json=payload)

        mapped = to_identifier("user@example.com")
        async with AsyncSupermemory(
            api_key="mock_key",
            base_url="https://example.test",
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(respond)),
        ) as client:
            service = SupermemoryPipecatService(
                api_key="mock_key",
                user_id="user@example.com",
                session_id="conversation-456",
            )
            service._supermemory_client = client
            await service._retrieve_memories("hello")
            await service._store_messages([{"role": "user", "content": "hello"}])

        self.assertEqual(
            set(paths),
            {
                f"/ns/{mapped}/profile",
                f"/ns/{mapped}/search",
                f"/ns/{mapped}/document",
            },
        )
