"""`namespace` is the v5 scope; `container_tag` stays readable as a deprecated alias."""

from __future__ import annotations

import unittest
import warnings

from supermemory_pipecat import SupermemoryPipecatService
from supermemory_pipecat import service as service_module


class TestNamespace(unittest.TestCase):
    def test_user_id_is_the_namespace(self) -> None:
        service = SupermemoryPipecatService(api_key="mock_key", user_id="user-123")
        self.assertEqual(service.namespace, "user-123")

    def test_container_tag_alias_warns_once(self) -> None:
        service_module._container_tag_warned = False
        service = SupermemoryPipecatService(api_key="mock_key", user_id="user-123")
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            self.assertEqual(service.container_tag, "user-123")
            self.assertEqual(service.container_tag, "user-123")
        deprecations = [w for w in caught if issubclass(w.category, DeprecationWarning)]
        self.assertEqual(len(deprecations), 1)
        self.assertIn("container_tag is deprecated, use namespace", str(deprecations[0].message))
