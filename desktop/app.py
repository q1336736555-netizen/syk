"""Windows desktop entry point for the portable OncoVault workstation."""

import argparse
from contextlib import contextmanager
import ctypes
from html.parser import HTMLParser
import multiprocessing
import os
from pathlib import Path
import secrets
import socket
import sys
import tempfile
import threading
import time
import traceback
import webbrowser

import httpx
import uvicorn

from backend.config import frontend_dist, portable_root
from backend.main import create_app


TITLE = "OncoVault — 肿瘤临床病例与科研工作台"
HOST = "127.0.0.1"


@contextmanager
def embedded_server(data: Path):
    app = create_app(data, require_local_token=True)
    if not (frontend_dist() / "index.html").is_file():
        raise RuntimeError("缺少前端资源，请复制完整的 OncoVault 文件夹。")
    config = uvicorn.Config(app, host=HOST, port=0, loop="asyncio", http="h11", ws="none",
                            lifespan="on", proxy_headers=False, server_header=False,
                            log_config=None, access_log=False, timeout_graceful_shutdown=8)
    server = uvicorn.Server(config)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind((HOST, 0))
        port = listener.getsockname()[1]
        url = f"http://{HOST}:{port}"
        worker = threading.Thread(target=server.run, kwargs={"sockets": [listener]},
                                  name="OncoVault-API", daemon=True)
        worker.start()
        try:
            deadline = time.monotonic() + 30
            while not server.started:
                if not worker.is_alive():
                    raise RuntimeError("本地服务启动失败。请检查数据目录是否可写、是否已有工作台打开。")
                if time.monotonic() >= deadline:
                    raise TimeoutError("等待本地服务启动超时。")
                time.sleep(0.04)
            with httpx.Client(base_url=url, trust_env=False, timeout=5) as client:
                health = client.get("/api/health", headers={"X-OncoVault-Token": app.state.local_token})
                health.raise_for_status()
                if health.json().get("service") != "OncoVault":
                    raise RuntimeError("本地服务健康检查失败。")
            yield url, app.state.local_token
        finally:
            server.should_exit = True
            worker.join(timeout=20)
            if worker.is_alive():
                raise RuntimeError("本地服务未能在规定时间内退出。")


class DesktopBridge:
    def __init__(self, data, token):
        self._data = data
        self._token = token

    def open_exports(self, token):
        if not isinstance(token, str) or not secrets.compare_digest(token.encode(), self._token.encode()):
            return False
        os.startfile(self._data / "exports")
        return True


def show_message(message, flags=0x40):
    return ctypes.windll.user32.MessageBoxW(None, message, TITLE, flags)


def run_window(url, data, token):
    try:
        import webview
        from webview.platforms import winforms

        if winforms.renderer != "edgechromium":
            raise RuntimeError("WebView2 Runtime unavailable")
        webview.settings["ALLOW_DOWNLOADS"] = True  # WebView2's native Save As dialog
        webview.settings["ALLOW_FILE_URLS"] = False
        window = webview.create_window(
            TITLE, url, width=1420, height=880, min_size=(1120, 700),
            background_color="#eef4f6", js_api=DesktopBridge(data, token),
        )
        failed = threading.Event()

        def watch_initialization():
            # WebView2 reports some initialization failures asynchronously, after showing the form.
            deadline = time.monotonic() + 30
            while not window.events.loaded.is_set():
                if window.events.closed.wait(0.2):
                    return
                if time.monotonic() >= deadline:
                    failed.set()
                    window.destroy()
                    return

        window.events.shown += watch_initialization
        icon = Path(getattr(sys, "_MEIPASS", portable_root())) / "desktop/assets/oncovault.ico"
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(data / ".runtime/webview"),
                      icon=str(icon))
        if not failed.is_set():
            return
    except Exception:
        # Missing runtime, CLR loading failure, or a synchronous renderer initialization error.
        pass

    if not webbrowser.open(url):
        raise RuntimeError("WebView2 和默认浏览器均无法打开。请检查本机浏览器配置。")
    show_message("WebView2 未能启动，工作台已在默认浏览器中打开。\n\n"
                 "使用期间请保留此窗口。使用完毕后，请关闭浏览器标签页，再按“确定”退出本地服务。")


class Bootstrap(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tokens = []
        self.assets = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("name") == "oncovault-token":
            self.tokens.append(attrs.get("content"))
        if tag == "script" and attrs.get("src"):
            self.assets.append(attrs["src"])
        if tag == "link" and attrs.get("rel") in ("stylesheet", "modulepreload"):
            self.assets.append(attrs["href"])


def smoke_test():
    import webview
    import clr

    if not (Path(webview.__file__).parent / "js/api.js").is_file() or not hasattr(clr, "AddReference"):
        raise RuntimeError("Missing desktop bindings")
    with tempfile.TemporaryDirectory(prefix=".oncovault-smoke-", dir=portable_root()) as temp:
        data = Path(temp) / "data"
        with embedded_server(data) as (url, token), httpx.Client(base_url=url, trust_env=False) as client:
            page = client.get("/")
            page.raise_for_status()
            html = Bootstrap()
            html.feed(page.text)
            if html.tokens != [token] or not html.assets:
                raise RuntimeError("Desktop bootstrap token or SPA assets missing")
            for asset in html.assets:
                if not asset.startswith("/assets/"):
                    raise RuntimeError("Unexpected SPA asset location")
                client.get(asset).raise_for_status()
            headers = {"X-OncoVault-Token": html.tokens[0]}
            for endpoint in ("health", "cases", "templates", "agent/providers", "analytics/overview"):
                path = "/api/" + endpoint
                if client.get(path).status_code != 401:
                    raise RuntimeError(f"Unauthenticated {path} did not return 401")
                response = client.get(path, headers=headers)
                response.raise_for_status()
                result = response.json()
                if response.status_code != 200 or not result:
                    raise RuntimeError(f"Unexpected authenticated response at {path}")
                if endpoint == "cases" and {case["case_code"] for case in result} != {
                    f"ONC-2026-{i:04d}" for i in range(1, 5)
                }:
                    raise RuntimeError("Demo case initialization failed")
            port = httpx.URL(url).port
        with socket.socket() as probe:
            probe.settimeout(1)
            if probe.connect_ex((HOST, port)) == 0:
                raise RuntimeError("Server port remained open after shutdown")
    return "PASS: SPA + bundled assets, 5 authenticated APIs (200/401), 4 demo cases, clean shutdown"


def main():
    parser = argparse.ArgumentParser(prog="OncoVault")
    parser.add_argument("--smoke-test", action="store_true")
    if parser.parse_args().smoke_test:
        try:
            report, code = smoke_test(), 0
        except Exception:
            report, code = "FAIL\n" + traceback.format_exc(), 1
        (portable_root() / "smoke-test.log").write_text(report + "\n", encoding="utf-8")
        if sys.stdout is not None:
            print(report)
        return code
    try:
        data = portable_root() / "data"
        with embedded_server(data) as (url, token):
            run_window(url, data, token)
        return 0
    except Exception as exc:
        show_message(str(exc), 0x10)
        return 1


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
