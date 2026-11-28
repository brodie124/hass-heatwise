#!/usr/bin/env bash
# Run Python tooling for Heatwise inside a per-checkout uv-managed virtualenv.
#
# HA 2026.11 needs Python >= 3.14.2; on the Windows host this runs in WSL:
#   wsl -d Ubuntu-24.04 -- bash scripts/dev/py.sh --setup
#   wsl -d Ubuntu-24.04 -- bash scripts/dev/py.sh pytest
#   wsl -d Ubuntu-24.04 -- bash scripts/dev/py.sh ruff check .
#   wsl -d Ubuntu-24.04 -- bash scripts/dev/py.sh ruff format --check .
#
# Behaviour:
#   * repo root = two levels above this script (works from any cwd);
#   * venv = $HOME/.venvs/heatwise-<first 12 hex of sha1(repo root path)>,
#     created with `uv venv --python 3.14` (uv downloads Python if needed);
#   * requirements_test.txt is (re)installed when the venv is new or the file's
#     hash changed since the last install;
#   * `--setup` does only the above; otherwise the remaining arguments are run
#     (from the repo root) inside the venv.
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HASH="$(printf '%s' "$ROOT" | sha1sum | cut -c1-12)"
VENV="$HOME/.venvs/heatwise-$HASH"
REQ="$ROOT/requirements_test.txt"
STAMP="$VENV/.requirements.sha256"

if ! command -v uv >/dev/null 2>&1; then
    echo "uv not found (expected at \$HOME/.local/bin/uv)" >&2
    exit 127
fi

if [ ! -x "$VENV/bin/python" ]; then
    mkdir -p "$HOME/.venvs"
    uv venv --python 3.14 "$VENV"
    rm -f "$STAMP"
fi

WANT="$(sha256sum "$REQ" | cut -d' ' -f1)"
HAVE="$(cat "$STAMP" 2>/dev/null || true)"
if [ "$WANT" != "$HAVE" ]; then
    uv pip install --python "$VENV/bin/python" -r "$REQ"
    printf '%s' "$WANT" >"$STAMP"
fi

if [ "${1:-}" = "--setup" ]; then
    echo "heatwise venv ready: $VENV"
    exit 0
fi

if [ "$#" -eq 0 ]; then
    echo "usage: py.sh --setup | py.sh <command> [args...]" >&2
    exit 2
fi

# Keep bytecode and tool caches out of the (Windows-mounted) working tree.
export PYTHONPYCACHEPREFIX="$VENV/pycache"
export VIRTUAL_ENV="$VENV"
export PATH="$VENV/bin:$PATH"
cd "$ROOT"
exec "$@"
