// Byte-identical copy of claude-shim.sh (tests/claude_shim.test.js enforces it).
// A compiled babysit binary has no assets dir, and Node can't import `.sh`
// text, so host launches write the shim from this string. The Dockerfile
// keeps copying the .sh file. Edit both together.
export const CLAUDE_SHIM_SOURCE = `#!/bin/bash
# Installed ahead of the real claude on PATH.
#
# Claude removes its auth variables (CLAUDE_CODE_OAUTH_TOKEN and friends) from
# every child process, so a nested \`claude -p\` run by an agent would fall back to
# the host /login instead of the subscription Babysit chose for this session.
# This reloads the token the way the agent's own launch does (entrypoint run_agent):
# the rc token, then the chosen account, which wins. Always exec, so the agent
# keeps its pid when this is the launch itself.
rc="\${BABYSIT_CLAUDE_RC:-/home/node/.babysitrc}"
account_env="\${BABYSIT_CLAUDE_ACCOUNT_ENV:-/home/node/.babysit-claude-account.env}"

# The rc is shell, so read only the one variable from a subshell, never its other effects
# A session that keeps the rc token out (BABYSIT_RC_EXCLUDE) never reloads it.
if [ -z "\${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -f "$rc" ] && [[ ",\${BABYSIT_RC_EXCLUDE:-}," != *,CLAUDE_CODE_OAUTH_TOKEN,* ]]; then
    rc_token="$(set -a; source "$rc" > /dev/null 2>&1; printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN:-}")"
    [ -n "$rc_token" ] && export CLAUDE_CODE_OAUTH_TOKEN="$rc_token"
fi

# Literal KEY=value lines, never evaluated as shell
if [ -f "$account_env" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
        [ -n "$line" ] && export "\${line?}"
    done < "$account_env"
fi

# A hot-swappable session keeps its token in Claude's credentials file, which
# Babysit rewrites on an account switch. The env token would outrank it.
if [ "\${BABYSIT_CLAUDE_HOT_SWAP:-}" = 1 ]; then
    unset CLAUDE_CODE_OAUTH_TOKEN
fi

# The real claude is the next one on PATH after this file's own directory. Moving
# only forward means several copies of this shim (the image's plus a hot-fixed one
# in a shared volume) chain to the real claude instead of calling each other
# forever. Builtins only, so a bare PATH cannot break the lookup.
self_dir="$(cd "\${BASH_SOURCE[0]%/*}" && pwd -P)"
IFS=: read -ra path_entries <<< "$PATH"

dirs=()
on_path=0
for entry in "\${path_entries[@]}"; do
    dir="$(cd "$entry" 2> /dev/null && pwd -P)" || continue
    dirs+=("$dir")
    [ "$dir" = "$self_dir" ] && on_path=1
done

# A babysit shim carries this marker on its second line (builtins only)
is_shim() {
    local first second
    { IFS= read -r first; IFS= read -r second; } < "$1" 2> /dev/null || return 1
    [ "$second" = "# Installed ahead of the real claude on PATH." ]
}

# On PATH: skip everything up to this directory. Run by absolute path: skip only this file.
skipping=$on_path
for dir in "\${dirs[@]}"; do
    if [ "$skipping" = 1 ]; then
        [ "$dir" = "$self_dir" ] && skipping=0
        continue
    fi
    [ "$dir" = "$self_dir" ] && continue
    [ -x "$dir/claude" ] || continue
    # Hot swap: an older shim further along (e.g. in the shared npm-global
    # volume) would put the rc token back into the env. This one already did
    # its work, so go straight to the real claude.
    if [ "\${BABYSIT_CLAUDE_HOT_SWAP:-}" = 1 ] && is_shim "$dir/claude"; then
        continue
    fi
    exec "$dir/claude" "$@"
done

echo "claude: not found on PATH" >&2
exit 127
`
