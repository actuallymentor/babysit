#!/usr/bin/env python3
"""Apply the host's Antigravity settings snapshot to the persistent state volume.

Babysit stages the host settings beside the volume (a seed straight into it
would reset choices made in earlier containers). Merge rules:
  - host snapshot wins for preferences (model, theme, permissions, ...)
  - trustedWorkspaces: union, plus /workspace (the container is the sandbox)
  - GEMINI_API_KEY without a Google login selects the Gemini API provider
Runs on every agent start, before agy; a no-op when nothing is staged.
"""

import json
import os
import sys
from pathlib import Path

home = Path.home()
seed = home / ".babysit-antigravity-settings.json"
state = home / ".gemini/antigravity-cli"
settings_path = state / "settings.json"
token = state / "antigravity-oauth-token"


def read(path):
    value = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must hold a JSON object")
    return value


try:
    api_key = bool(os.environ.get("GEMINI_API_KEY")) and not token.exists()
    if seed.exists() or api_key or not settings_path.exists():
        existing = read(settings_path)
        settings = read(seed) if seed.exists() else dict(existing)
        trust = [*existing.get("trustedWorkspaces", []), *settings.get("trustedWorkspaces", []), "/workspace"]
        settings["trustedWorkspaces"] = list(dict.fromkeys(path for path in trust if isinstance(path, str)))
        if api_key:
            settings["modelProvider"] = "gemini"
        state.mkdir(parents=True, exist_ok=True)
        settings_path.write_text(json.dumps(settings, indent=2) + "\n")
        seed.unlink(missing_ok=True)
except (OSError, ValueError, TypeError) as error:
    print(f"Antigravity settings setup failed: {error}", file=sys.stderr)
    # Only an agy frontend depends on these settings
    command = sys.argv[1:]
    primary = command[:1] == ["agy"] or command[1:4] == ["/home/node/.babysit-capture/capture.py", "launch", "antigravity"]
    sys.exit(1 if primary else 0)
