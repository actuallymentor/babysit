#!/usr/bin/env python3
"""Apply the host's Antigravity settings snapshot to the persistent state volume.

Babysit stages the host settings beside the volume (a seed straight into it
would reset choices made in earlier containers). Merge rules:
  - volume keeps its own keys; host snapshot wins where both set one
  - trustedWorkspaces: union, plus /workspace (the container is the sandbox)
  - GEMINI_API_KEY without a Google login selects the Gemini API provider
Runs before agy (entrypoint); other agents' sessions exit at once.
"""

import json
import os
import sys
import tempfile
from pathlib import Path

home = Path.home()
seed = home / ".babysit-antigravity-settings.json"
state = home / ".gemini/antigravity-cli"
settings_path = state / "settings.json"
token = state / "antigravity-oauth-token"


def staged_login():
    # Babysit bind-mounts this launch's login onto the token path. A plain file
    # is left over in the volume (or an in-container login), never this launch's host login.
    try:
        with open("/proc/self/mountinfo") as mounts:
            return any(line.split()[4] == str(token) for line in mounts if len(line.split()) > 4)
    except OSError:
        return False


def read(path):
    value = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must hold a JSON object")
    return value


# Only an agy frontend reads these settings: other agents' sessions skip the work
command = sys.argv[1:]
primary = Path(command[0]).name == "agy" if command else False
primary = primary or command[1:4] == ["/home/node/.babysit-capture/capture.py", "launch", "antigravity"]
if not primary:
    sys.exit(0)

try:
    # An explicit API key beats a leftover token; a staged host login beats both
    api_key = bool(os.environ.get("GEMINI_API_KEY")) and not staged_login()
    logged_in = token.exists() and not api_key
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
except (OSError, ValueError, TypeError, AttributeError) as error:
    print(f"Antigravity settings setup failed: {error}", file=sys.stderr)
    sys.exit(1)
