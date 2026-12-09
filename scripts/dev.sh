#!/usr/bin/env bash
# Run ApplyPilot services from the repository root.
# Usage: ./scripts/dev.sh [backend|frontend] [extra args...]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVICE="${1:-backend}"
shift || true

case "$SERVICE" in
  backend)
    cd "$ROOT/backend"
    exec uv run uvicorn app.main:app --reload --port "${PORT:-8000}" "$@"
    ;;
  frontend)
    cd "$ROOT/frontend"
    exec pnpm dev "$@"
    ;;
  *)
    echo "usage: $0 [backend|frontend] [extra args...]" >&2
    exit 2
    ;;
esac
