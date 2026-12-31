#!/usr/bin/env python3
"""Apply the host's Antigravity settings snapshot to the persistent state volume.

Babysit stages the host settings beside the volume (a seed straight into it
would reset choices made in earlier containers). Merge rules:
  - volume keeps its own keys; host snapshot wins where both set one
  - trustedWorkspaces: union, plus /workspace (the container is the sandbox)
  - GEMINI_API_KEY without a Google login selects the Gemini API provider
MCP servers: agy sends `headers` and `env` values as written, so `${NAME}` in
them is filled in here from this session's environment. A name the session
does not have stays as written: the server then fails loudly, not half-authed.
Runs before agy (entrypoint); other agents' sessions exit at once.
"""

import json
import os
import re
import sys
import tempfile
from pathlib import Path

home = Path.home()
seed = home / ".babysit-antigravity-settings.json"
state = home / ".gemini/antigravity-cli"
settings_path = state / "settings.json"
token = state / "antigravity-oauth-token"
mcp_path = home / ".gemini/config/mcp_config.json"


def read(path):
    value = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must hold a JSON object")
    return value


def expand(value):
    """Fill `${NAME}` from the environment; unknown names stay as written."""
    if not isinstance(value, str):
        return value
    return re.sub(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", lambda match: os.environ.get(match[1], match[0]), value)


def expand_mcp(config):
    """A copy of mcp_config.json with every server's headers and env expanded."""
    servers = config.get("mcpServers")
    if not isinstance(servers, dict):
        return config

    def expanded(server):
        if not isinstance(server, dict):
            return server
        fields = {key: server[key] for key in ("headers", "env") if isinstance(server.get(key), dict)}
        return {**server, **{key: {name: expand(value) for name, value in field.items()} for key, field in fields.items()}}

    return {**config, "mcpServers": {name: expanded(server) for name, server in servers.items()}}


# Only an agy frontend reads these settings: other agents' sessions skip the work
command = sys.argv[1:]
primary = Path(command[0]).name == "agy" if command else False
primary = primary or command[1:4] == ["/home/node/.babysit-capture/capture.py", "launch", "antigravity"]
if not primary:
    sys.exit(0)

try:
    # A Google login (staged by docker cp before start) beats an API key
    logged_in = token.exists()
    api_key = bool(os.environ.get("GEMINI_API_KEY")) and not logged_in
    staged = read(seed)
    # Volume keeps its own keys; the host snapshot wins where both set one
    existing = read(settings_path)
    settings = {**existing, **staged}
    listed = lambda source: source.get("trustedWorkspaces") if isinstance(source.get("trustedWorkspaces"), list) else []
    trust = [*listed(existing), *listed(staged), "/workspace"]
    settings["trustedWorkspaces"] = list(dict.fromkeys(path for path in trust if isinstance(path, str)))
    if api_key:
        settings["modelProvider"] = "gemini"
    elif logged_in and "modelProvider" not in staged:
        # An earlier API-key launch must not pin a later Google login to the API route
        settings.pop("modelProvider", None)
    if settings != existing:
        state.mkdir(parents=True, exist_ok=True)
        # Unique temp per writer: concurrent launches share this volume
        descriptor, partial = tempfile.mkstemp(dir=state, prefix=".settings.", suffix=".json")
        with os.fdopen(descriptor, "w") as file:
            file.write(json.dumps(settings, indent=2) + "\n")
        os.replace(partial, settings_path)
    seed.unlink(missing_ok=True)

    # The staged host MCP setup names secrets, this session's environment holds them
    mcp = read(mcp_path)
    mcp_expanded = expand_mcp(mcp)
    if mcp_expanded != mcp:
        mcp_path.write_text(json.dumps(mcp_expanded, indent=2) + "\n")
except (OSError, ValueError, TypeError, AttributeError) as error:
    print(f"Antigravity settings setup failed: {error}", file=sys.stderr)
    sys.exit(1)
