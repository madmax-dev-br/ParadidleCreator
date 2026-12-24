#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
PORT="${PORT:-8765}"

if [ ! -d "$FRONTEND_DIR/dist" ]; then
  echo ">>> Compilando frontend React + Three.js..."
  (cd "$FRONTEND_DIR" && npm install && npm run build)
fi

echo ">>> Iniciando ParadidleCreator AI Studio em http://127.0.0.1:$PORT"
cd "$BACKEND_DIR"
exec .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT"
