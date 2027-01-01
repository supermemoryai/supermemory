# Supermemory Pydantic AI

Long-term memory for [Pydantic AI](https://ai.pydantic.dev) agents, powered by [Supermemory](https://supermemory.ai).

`Supermemory` is a Pydantic AI capability. Before each run it recalls the user's profile and the memories relevant to the prompt, and after the run it saves the exchange. A Supermemory outage never fails a run.

## Installation

```bash
pip install supermemory-pydantic-ai
```

```bash
export SUPERMEMORY_API_KEY=your_supermemory_api_key
```

Create a key at [console.supermemory.ai](https://console.supermemory.ai). Requires Python 3.11+ and `pydantic-ai-slim` 2.77.0 or later.

## Quick start

```python
from pydantic_ai import Agent
from supermemory_pydantic_ai import Supermemory

agent = Agent(
    "openai:gpt-5.2",
    capabilities=[Supermemory("user-123")],
)

result = await agent.run("I prefer Rust for CLI tools.")
result = await agent.run(
    "Which language should I use for my next CLI?",
    message_history=result.all_messages(),
)
```

The first argument is the Supermemory namespace: use a stable ID for the user (or project) whose memory this is.

## How it works

- **Recall.** At the start of each run, the capability searches the namespace for the run's prompt and, in the first run of a conversation, loads the user profile. The memories go into the request right before the user's prompt, as a `SupermemoryMemoriesPart` that Pydantic AI frames as data, not instructions.
- **Prompt caching.** Memories become part of the message history, so later runs send them unchanged and the provider's prompt cache keeps hitting. The profile is not repeated in later runs, and search results already shown are left out.
- **Timeouts.** Recall is capped at 3 seconds and a save at 5 seconds, with no retries. On a failure or timeout the run continues without memories, and a profile that failed to load is fetched again on the next run.
- **Saving.** After a run, the prompt and the output are added to one Supermemory document per conversation, keyed by Pydantic AI's `conversation_id`. Structured output is saved as JSON.

## Options

```python
Supermemory(
    "user-123",
    api_key=None,             # defaults to SUPERMEMORY_API_KEY
    mode="full",              # "profile", "query" or "full"
    store_conversations=True, # save each run's prompt and output
    base_url=None,            # custom Supermemory API URL
)
```

| `mode` | Recalls |
| --- | --- |
| `"profile"` | The user profile, once per conversation |
| `"query"` | Search results for each run's prompt |
| `"full"` (default) | Both |

An agent has one `Supermemory` capability. Failures are logged with the standard `logging` module under `supermemory_pydantic_ai.capability`.

## Development

```bash
cd packages/pydantic-ai-python
python -m pip install -e . pytest pytest-asyncio
python -m pytest
```

## License

MIT
