#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -x ".venv/bin/python" ]; then
  echo "[1/2] Creazione ambiente virtuale locale..."
  if command -v uv >/dev/null 2>&1; then
    uv venv --python 3.12
  elif command -v python3 >/dev/null 2>&1; then
    python3 -m venv .venv
  else
    echo "[ERRORE] Python 3 o uv non trovato. Installa Python 3.10+ o uv e riprova."
    exit 1
  fi
fi

if [ ! -f ".venv/.deps_installed" ]; then
  echo "[2/2] Installazione dipendenze Python (solo al primo avvio)..."
  if command -v uv >/dev/null 2>&1; then
    uv pip install -r requirements.txt
  else
    .venv/bin/python -m pip install --upgrade pip
    .venv/bin/python -m pip install -r requirements.txt
  fi
  touch .venv/.deps_installed
fi

exec .venv/bin/python run_local.py
