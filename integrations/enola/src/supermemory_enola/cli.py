"""Generate and publish Enola snapshots or launch Enola as a local MCP server."""

import argparse
import json
import os
import subprocess
import sys
import sysconfig
from pathlib import Path
from urllib.error import URLError

from filelock import FileLock

from .ingest import Documents, sync


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("sync", "mcp"):
        commands.add_parser(command).add_argument("checkout", type=Path)

    args = parser.parse_args()
    checkout = args.checkout.expanduser().resolve()
    if not checkout.is_dir():
        parser.error(f"Checkout directory not found: {checkout}")

    executable = "enola.exe" if os.name == "nt" else "enola"
    enola = Path(sysconfig.get_path("scripts")) / executable
    if not enola.is_file():
        parser.error("Enola is missing from this Python environment. Reinstall supermemory-enola.")

    env = os.environ.copy()
    key = env.pop("SUPERMEMORY_API_KEY", "")
    env.update(ENOLA_NO_UPDATE_CHECK="1", ENOLA_NO_PROMPTS="1")

    try:
        if args.command == "mcp":
            return subprocess.call(
                [str(enola), "--no-dashboard", str(checkout)], cwd=checkout, env=env
            )

        namespace = env.get("SUPERMEMORY_NAMESPACE", "")
        base_url = env.get("SUPERMEMORY_API_URL", "https://api.supermemory.ai")
        api = Documents(base_url, namespace, key)

        state = checkout / ".enola"
        state.mkdir(exist_ok=True)
        with FileLock(state / "supermemory-sync.lock"):
            run = subprocess.run(
                [str(enola), "--generate", "--no-cluster", str(checkout)],
                cwd=checkout,
                env=env,
                stdout=sys.stderr,
                stderr=subprocess.PIPE,
                text=True,
            )
            sys.stderr.write(run.stderr)
            if run.returncode:
                return run.returncode
            # The pinned CLI reports the artifact directory after writing it.
            # Use that path so custom Enola output settings cannot select old artifacts.
            for line in reversed(run.stderr.splitlines()):
                if line.startswith("  Output:"):
                    directory = Path(line.partition(":")[2].strip())
                    print(json.dumps(sync(directory, api)))
                    return 0
            raise ValueError("Enola did not report a snapshot output directory")
    except (OSError, URLError, ValueError, RuntimeError, KeyError) as error:
        print(f"supermemory-enola: {error}", file=sys.stderr)
        return 1
