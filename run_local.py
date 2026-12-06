from __future__ import annotations

import socket
import threading
import time
import webbrowser

import uvicorn

from server.main import app


def find_available_port(preferred: int = 8000) -> int:
    for port in (preferred, 8001, 8080, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return preferred


def main() -> None:
    port = find_available_port(8000)
    url = f"http://127.0.0.1:{port}"

    def _open_browser() -> None:
        time.sleep(1.1)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    print("====================================================")
    print("  YGO Edison Proxy Forge - Versione Locale Python")
    print(f"  App attiva su: {url}")
    print("  Non chiudere questa finestra finche' usi l'app.")
    print("====================================================")

    threading.Thread(target=_open_browser, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
