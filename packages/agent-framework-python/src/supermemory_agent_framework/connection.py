"""Shared connection class for Supermemory Agent Framework integrations.

Provides a single connection object that holds the SDK client, namespace,
conversation ID, and entity context — shared across middleware, tools, and
context providers.
"""

import os
import uuid
import warnings
from typing import Optional

import supermemory

from .exceptions import SupermemoryConfigurationError
from .identifiers import to_identifier

_container_tag_warned = False


def _warn_container_tag() -> None:
    global _container_tag_warned
    if not _container_tag_warned:
        _container_tag_warned = True
        warnings.warn(
            "supermemory-agent-framework: container_tag is deprecated, use namespace",
            DeprecationWarning,
            stacklevel=3,
        )


class AgentSupermemory:
    """Shared Supermemory connection for middleware, tools, and context providers.

    Centralizes API client creation, namespace, conversation ID, and
    entity context so that all integration points share the same session.

    Example:
        ```python
        from supermemory_agent_framework import AgentSupermemory

        conn = AgentSupermemory(
            api_key="your-key",
            namespace="user-123",
            entity_context="The user is a Python developer who prefers async code.",
        )
        ```
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        namespace: Optional[str] = None,
        entity_context: Optional[str] = None,
        conversation_id: Optional[str] = None,
        container_tag: Optional[str] = None,
    ) -> None:
        """Initialize the shared Supermemory connection.

        Args:
            api_key: Supermemory API key. Falls back to SUPERMEMORY_API_KEY env var.
            namespace: v5 namespace that scopes memories (e.g., user ID). Defaults to "msft_agent_chat".
            entity_context: Custom context about the user/entity to prepend to memories.
            conversation_id: Conversation ID for grouping messages. Auto-generated if None.
            container_tag: Deprecated alias for namespace.
        """
        if container_tag is not None:
            _warn_container_tag()
            if namespace is not None and namespace != container_tag:
                raise SupermemoryConfigurationError(
                    "namespace and container_tag are both set and differ; pass only namespace."
                )

        resolved_namespace = namespace or container_tag or "msft_agent_chat"
        try:
            mapped_namespace = to_identifier(resolved_namespace)
        except ValueError as e:
            raise SupermemoryConfigurationError(
                "namespace must be a non-empty string"
            ) from e

        resolved_api_key = api_key or os.getenv("SUPERMEMORY_API_KEY")
        if not resolved_api_key:
            raise SupermemoryConfigurationError(
                "SUPERMEMORY_API_KEY environment variable is required but not set. "
                "Pass api_key parameter or set the environment variable."
            )

        self.client: supermemory.AsyncSupermemory = supermemory.AsyncSupermemory(
            api_key=resolved_api_key
        )
        self.namespace: str = mapped_namespace
        self.conversation_id: str = conversation_id or str(uuid.uuid4())
        self.custom_id: str = f"conversation_{self.conversation_id}"
        self.entity_context: Optional[str] = entity_context

    @property
    def container_tag(self) -> str:
        """Deprecated alias for namespace."""
        _warn_container_tag()
        return self.namespace

    @container_tag.setter
    def container_tag(self, value: str) -> None:
        _warn_container_tag()
        try:
            self.namespace = to_identifier(value)
        except ValueError as e:
            raise SupermemoryConfigurationError(
                "namespace must be a non-empty string"
            ) from e
