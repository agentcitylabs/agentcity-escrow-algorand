#!/bin/sh
# Runs the pinned Puya backend from upstream/puya-sol/puya/.venv for puya-sol.
#
# The venv finds puya through editable-install .pth files. CPython skips a .pth
# file that carries the macOS "hidden" flag, and something on the lab machine
# keeps setting that flag inside .venv (observed 2026-12-18), which made every
# compile fail with "No module named 'puya'". puya-sol removes PYTHONPATH from
# the backend's environment on purpose, so this wrapper names the same source
# directories itself. It runs the same interpreter and the same code.
LAB=$(cd "$(dirname "$0")/.." && pwd)
PUYA_DIR="$LAB/upstream/puya-sol/puya"
PYTHONPATH="$PUYA_DIR/src:$PUYA_DIR/stubs"
export PYTHONPATH
exec "$PUYA_DIR/.venv/bin/puya" "$@"
