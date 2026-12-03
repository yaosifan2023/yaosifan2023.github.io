import asyncio
import os
import socket
import sys
import threading
import time
import webbrowser
from urllib.request import ProxyHandler, build_opener

import uvicorn.loops.asyncio
import uvicorn.protocols.http.h11_impl
from pathlib import Path

from uvicorn import Config, Server

if sys.platform == "win32":
    data = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "FanBuddy"
else:
    data = Path.home() / "Library" / "Application Support" / "FanBuddy"
data.mkdir(parents=True, exist_ok=True)
os.environ["FANBUDDY_DATA_DIR"] = str(data)

from app import app


def server_config():
    return Config(app, host="127.0.0.1", loop="asyncio", http="h11", ws="none",
                  lifespan="off", log_config=None, access_log=False)


def main():
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    if "--self-test" in sys.argv:
        assert any(route.path == "/api/config" for route in app.routes)
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        url = "http://127.0.0.1:{}/".format(listener.getsockname()[1])
        server = Server(server_config())
        thread = threading.Thread(target=lambda: server.run(sockets=[listener]), daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                if not thread.is_alive():
                    raise RuntimeError("Server stopped before it was ready")
                time.sleep(0.05)
            opener = build_opener(ProxyHandler({}))
            for path, expected in [("", b"FanBuddy"), ("api/config", b"model_options")]:
                with opener.open(url + path, timeout=4) as result:
                    assert expected in result.read()
        finally:
            server.should_exit = True
            thread.join(timeout=3)
            listener.close()
        return
    import tkinter as tk
    from tkinter import ttk

    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    url = "http://127.0.0.1:{}/".format(listener.getsockname()[1])
    server = Server(server_config())
    thread = threading.Thread(target=lambda: server.run(sockets=[listener]), daemon=True)
    thread.start()
    window = tk.Tk()
    window.title("FanBuddy")
    window.resizable(False, False)
    panel = ttk.Frame(window, padding=24)
    panel.grid()
    ttk.Label(panel, text="FanBuddy 工作台").grid(row=0, column=0, columnspan=2, sticky="w")
    status = ttk.Label(panel, text="正在启动本地服务…")
    status.grid(row=1, column=0, columnspan=2, pady=(6, 15), sticky="w")
    button = ttk.Button(panel, text="打开工作台", command=lambda: webbrowser.open(url), state="disabled")
    button.grid(row=2, column=0, padx=(0, 9))

    def close():
        server.should_exit = True
        window.destroy()

    ttk.Button(panel, text="退出", command=close).grid(row=2, column=1)
    window.protocol("WM_DELETE_WINDOW", close)
    deadline = time.monotonic() + 15

    def ready():
        if server.started:
            status.configure(text="工作台已启动")
            button.configure(state="normal")
            webbrowser.open(url)
        elif thread.is_alive() and time.monotonic() < deadline:
            window.after(100, ready)
        else:
            status.configure(text="启动失败，请退出后重试。")

    window.after(100, ready)
    try:
        window.mainloop()
    finally:
        server.should_exit = True
        thread.join(timeout=3)
        listener.close()


if __name__ == "__main__":
    main()
