"""aiohttp application: REST API + WebSocket + the web pages in public/."""
from __future__ import annotations

from pathlib import Path

from aiohttp import web

from .api import routes as api_routes
from .social import routes as social_routes
from .db import Database
from .realtime import Hub

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"


@web.middleware
async def headers_middleware(request: web.Request, handler):
    try:
        resp = await handler(request)
    except web.HTTPException as exc:
        if request.path.startswith("/api/") and exc.content_type != "application/json":
            return web.json_response({"error": exc.reason}, status=exc.status)
        raise
    # Pages and scripts change while you develop; always fetch the latest.
    if not request.path.startswith("/api/") and request.path != "/ws":
        resp.headers.setdefault("Cache-Control", "no-cache")
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "no-referrer")
    return resp


async def healthz(request: web.Request):
    request.app["db"].one("SELECT 1 AS ok")
    return web.json_response({"ok": True})


async def index(request: web.Request):
    return web.FileResponse(PUBLIC / "index.html")


def create_app(db_path: Path | None = None) -> web.Application:
    app = web.Application(middlewares=[headers_middleware], client_max_size=1024 * 1024)
    db = Database(db_path or ROOT / "data" / "voxt.db")
    app["db"] = db
    app["hub"] = Hub(db)

    app.add_routes(api_routes)
    app.add_routes(social_routes)
    app.router.add_get("/ws", app["hub"].handle)
    app.router.add_get("/healthz", healthz)
    app.router.add_get("/", index)
    app.router.add_static("/", PUBLIC, show_index=False, follow_symlinks=False)

    async def close_db(_app):
        db.conn.close()

    app.on_cleanup.append(close_db)
    return app
