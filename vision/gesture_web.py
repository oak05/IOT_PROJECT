"""Serve the gesture camera UI and analyze frames from the local browser."""

import argparse
import asyncio
import webbrowser
from dataclasses import asdict
from pathlib import Path

import cv2
import numpy as np
from aiohttp import WSMsgType, web

from car_chat import add_chat_routes
from gesture_preview import CONTROL_MODES, MODEL_PATH, VEHICLES, GestureTracker


WEB_ROOT = Path(__file__).with_name("web")
PAGE_FILES = {
    "/": "index.html",
    "/style.css": "style.css",
    "/app.js": "app.js",
    "/simulator.js": "simulator.js",
    "/world.js": "world.js",
    "/chase-view.js": "chase-view.js",
    "/hud.js": "hud.js",
    "/chat.js": "chat.js",
    "/media/gojo.mp4": "media/gojo.mp4",
    **{f"/fonts/{font.name}": f"fonts/{font.name}"
       for pattern in ("*.woff2", "*.css") for font in (WEB_ROOT / "fonts").glob(pattern)},
}


def make_app(model_path, port, open_browser):
    url = f"http://127.0.0.1:{port}"
    origins = {url, f"http://localhost:{port}"}
    app = web.Application()
    connections = set()

    async def show_page(request):
        return web.FileResponse(WEB_ROOT / PAGE_FILES[request.path])

    async def analyze(request):
        origin = request.headers.get("Origin")
        if origin not in origins or origin != f"http://{request.host}":
            raise web.HTTPForbidden()
        mode = request.query.get("mode", "gesture")
        if mode not in CONTROL_MODES:
            raise web.HTTPBadRequest(text="Unknown control mode")
        vehicle = request.query.get("vehicle", "tuktuk")
        if vehicle not in VEHICLES:
            raise web.HTTPBadRequest(text="Unknown vehicle")
        socket = web.WebSocketResponse(max_msg_size=256 * 1024, compress=False)
        await socket.prepare(request)
        connections.add(socket)
        try:
            with GestureTracker(model_path, mode, vehicle) as tracker:
                await socket.send_json({"ready": True})
                async for message in socket:
                    if message.type != WSMsgType.BINARY:
                        await socket.close(code=1003, message=b"Expected a JPEG frame")
                        break
                    if not message.data.startswith(b"\xff\xd8"):
                        await socket.close(code=1007, message=b"Invalid JPEG frame")
                        break
                    frame = cv2.imdecode(np.frombuffer(message.data, np.uint8), cv2.IMREAD_COLOR)
                    if frame is None or max(frame.shape[:2]) > 1024:
                        await socket.close(code=1007, message=b"Invalid frame size")
                        break
                    await socket.send_json(asdict(tracker.read(frame)))
        finally:
            connections.discard(socket)
        return socket

    async def close_connections(_app):
        for socket in list(connections):
            await socket.close(code=1001, message=b"Server stopped")

    async def launch_browser(_app):
        asyncio.get_running_loop().call_later(0.5, webbrowser.open, url)

    app.add_routes([web.get(path, show_page) for path in PAGE_FILES])
    app.router.add_get("/frames", analyze)
    add_chat_routes(app, origins)
    app.on_shutdown.append(close_connections)
    if open_browser:
        app.on_startup.append(launch_browser)
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    parser.add_argument("--open", action="store_true", help="Open the browser at startup")
    args = parser.parse_args()
    if not args.model.is_file():
        parser.error(f"Gesture model not found: {args.model}")
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    web.run_app(make_app(args.model, args.port, args.open), host="127.0.0.1", port=args.port,
                print=lambda message: print(message, flush=True))


if __name__ == "__main__":
    main()
