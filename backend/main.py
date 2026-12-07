import asyncio
from contextlib import asynccontextmanager, closing
from ipaddress import ip_address
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.responses import HTMLResponse, JSONResponse
from starlette.staticfiles import StaticFiles

from .config import Paths, frontend_dist, portable_root
from .database import connect, data_owner, init_db
from .exporter import recover_restore
from .routers import agent, analytics, cases, events, export_backup, templates
from .seed import seed


VITE_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")


class RequestGate:
    """Allow concurrent operations, draining in-flight streams before a full backup or restore."""

    def __init__(self):
        self.condition = asyncio.Condition()
        self.readers = self.waiting = 0
        self.exclusive = False

    @asynccontextmanager
    async def hold(self, exclusive):
        async with self.condition:
            if exclusive:
                self.waiting += 1
                try:
                    await self.condition.wait_for(lambda: not self.readers and not self.exclusive)
                    self.exclusive = True
                finally:
                    self.waiting -= 1
                    self.condition.notify_all()
            else:
                await self.condition.wait_for(lambda: not self.exclusive and not self.waiting)
                self.readers += 1
        try:
            yield
        finally:
            async with self.condition:
                if exclusive:
                    self.exclusive = False
                else:
                    self.readers -= 1
                self.condition.notify_all()


def _loopback(host):
    if host == "localhost":
        return True
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


class LocalAccess:
    def __init__(self, app, *, desktop):
        self.app = app
        self.desktop = desktop

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = Headers(scope=scope)
        host = headers.get("host", "")
        peer = (scope.get("client") or ("",))[0]
        origin = headers.get("origin")
        try:
            name = urlsplit("//" + host).hostname
        except ValueError:
            name = None
        test_client = peer == "testclient" and name == "testserver"
        if not (test_client or (_loopback(name) and (peer in ("", "testclient") or _loopback(peer)))):
            return await JSONResponse({"detail": "Loopback access required"}, 403)(scope, receive, send)
        if origin and origin != f"{scope['scheme']}://{host}" and (self.desktop or origin not in VITE_ORIGINS):
            return await JSONResponse({"detail": "Untrusted origin"}, 403)(scope, receive, send)
        if scope["path"].startswith("/api/"):
            token = scope["app"].state.local_token
            if token and scope["method"] != "OPTIONS" and not secrets.compare_digest(
                headers.get("x-oncovault-token", "").encode(), token.encode()
            ):
                return await JSONResponse({"detail": "Local token required"}, 401)(scope, receive, send)
            exclusive = scope["path"].rstrip("/") in {"/api/backup/create", "/api/backup/restore"}
            async with scope["app"].state.gate.hold(exclusive):
                return await self.app(scope, receive, send)
        return await self.app(scope, receive, send)


class SPAFiles(StaticFiles):
    def __init__(self, directory, *, desktop=False):
        super().__init__(directory=directory, html=True)
        self.index = Path(directory) / "index.html"
        self.template = self.index.read_bytes() if desktop else None

    def file_response(self, full_path, stat_result, scope, status_code=200):
        if self.template is not None and Path(full_path) == self.index:
            token = scope["app"].state.local_token
            tag = f'<meta name="oncovault-token" content="{token}">'.encode("ascii")
            html = self.template.replace(b"</head>", tag + b"</head>", 1)
            return HTMLResponse(
                b"" if scope["method"] == "HEAD" else html,
                headers={"Content-Length": str(len(html)), "Cache-Control": "no-store",
                         "Content-Security-Policy": "frame-ancestors 'none'", "Referrer-Policy": "no-referrer"},
            )
        return super().file_response(full_path, stat_result, scope, status_code)

    async def get_response(self, path, scope):
        if path == "api" or path.startswith(("api/", "api\\")):
            raise HTTPException(404)
        try:
            return await super().get_response(path, scope)
        except HTTPException as exc:
            if exc.status_code != 404 or Path(path).suffix or scope["method"] not in ("HEAD", "GET"):
                raise
            return await super().get_response("index.html", scope)


def create_app(data_dir: Path | str | None = None, *, require_local_token: bool = False) -> FastAPI:
    paths = Paths(Path(data_dir).resolve() if data_dir is not None else portable_root() / "data")

    @asynccontextmanager
    async def lifespan(app):
        with data_owner(paths):
            paths.create()
            recover_restore(paths)
            with closing(connect(paths.db)) as conn:
                init_db(conn)
                seed(conn)
            previous_temp = tempfile.tempdir
            tempfile.tempdir = str(paths.runtime)
            app.state.local_token = secrets.token_urlsafe(32) if require_local_token else None
            app.state.gate = RequestGate()
            try:
                yield
            finally:
                tempfile.tempdir = previous_temp

    app = FastAPI(title="OncoVault", version="1.0", lifespan=lifespan, docs_url=None, redoc_url=None)
    app.state.paths = paths
    app.add_middleware(CORSMiddleware, allow_origins=[] if require_local_token else list(VITE_ORIGINS),
                       allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["*"])
    app.add_middleware(LocalAccess, desktop=require_local_token)

    @app.exception_handler(RequestValidationError)
    async def invalid_input(request, exc):
        # Framework defaults echo invalid fields, including malformed API keys or pasted records.
        errors = [{"loc": e["loc"], "type": e["type"], "msg": "Invalid input"} for e in exc.errors()]
        return JSONResponse({"detail": errors}, status_code=422)

    @app.get("/api/health")
    def health():
        return {"status": "ok", "service": "OncoVault"}

    for module in (cases, events, templates, analytics, export_backup, agent):
        app.include_router(module.router, prefix="/api")
    dist = frontend_dist()
    if (dist / "index.html").is_file():
        app.mount("/", SPAFiles(directory=dist, desktop=require_local_token), name="frontend")
    return app


app = create_app()
