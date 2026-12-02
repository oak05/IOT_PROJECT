"""Serve the gesture camera UI and analyze frames from the local browser."""

import argparse
import asyncio
import json
import os
import sys
import time
import webbrowser
from dataclasses import asdict
from pathlib import Path

import cv2
import numpy as np
from aiohttp import WSMsgType, web

from gesture_preview import CONTROL_MODES, MODEL_PATH, VEHICLES, GestureTracker

# The chat page lives with the Pi-side services in station/. Mounting it here puts it one tab away
# from the simulator, on the same server.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "station"))
from chat import add_chat_routes  # noqa: E402


WEB_ROOT = Path(__file__).with_name("web")
PAGE_FILES = {
    "/": "index.html",
    "/style.css": "style.css",
    "/app.js": "app.js",
    "/simulator.js": "simulator.js",
    "/motion.js": "motion.js",
    "/drift.js": "drift.js",
    "/world.js": "world.js",
    "/orders.js": "orders.js",
    "/spill.js": "spill.js",
    "/tuning.js": "tuning.js",
    "/chase-view.js": "chase-view.js",
    "/hud.js": "hud.js",
    "/media/gojo.mp4": "media/gojo.mp4",
    **{f"/fonts/{font.name}": f"fonts/{font.name}"
       for pattern in ("*.woff2", "*.css") for font in (WEB_ROOT / "fonts").glob(pattern)},
}


def make_app(model_path, port, open_browser, mqtt_host=None, mqtt_port=1883, real_car=False):
    url = f"http://127.0.0.1:{port}"
    origins = {url, f"http://localhost:{port}"}
    app = web.Application()
    connections = set()
    bridge = None

    async def show_page(request):
        path = WEB_ROOT / PAGE_FILES[request.path]
        # Revalidate UI files together on reload, even when the browser has a cached copy.
        headers = {"Cache-Control": "no-cache"} if path.suffix in {".html", ".js", ".css"} else None
        return web.FileResponse(path, headers=headers)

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
        lock, stream = (bridge.attach(socket) if bridge else (asyncio.Lock(), None))
        seq = 0
        try:
            with GestureTracker(model_path, mode, vehicle) as tracker:
                async with lock:
                    await socket.send_json({"ready": True, "mqtt": mqtt_host if bridge else None,
                                           "real": bool(bridge and real_car)})
                async for message in socket:
                    if message.type == WSMsgType.TEXT:
                        try:
                            data = json.loads(message.data)
                        except ValueError:
                            data = None
                        if isinstance(data, dict) and data.get("action") == "cancel_auto_forward":
                            tracker.cancel_auto_forward()
                            if bridge:
                                seq += 1
                                bridge.cancel_auto_forward(stream, seq)
                            continue
                        if bridge and isinstance(data, dict) and isinstance(data.get("telemetry"), dict):
                            bridge.telemetry(data["telemetry"])
                            continue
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
                    # Epoch milliseconds, as mqtt_control.epoch_ms() gives. Importing that module needs
                    # paho-mqtt, which the plain simulator (requirements-ui.txt) does not install.
                    t_cap, captured = time.time_ns() // 1_000_000, time.monotonic()
                    pose, hands, aspect = tracker.observe(frame)
                    reading = tracker.reading(pose, hands)
                    if bridge:
                        seq += 1
                        bridge.publish_gesture(stream, seq, t_cap, pose, hands, aspect, captured)
                    async with lock:
                        await socket.send_json(asdict(reading))
        finally:
            connections.discard(socket)
            if bridge:
                bridge.end_stream(stream, seq)
                bridge.detach(socket)
        return socket

    async def close_connections(_app):
        for socket in list(connections):
            await socket.close(code=1001, message=b"Server stopped")

    async def start_bridge(_app):
        nonlocal bridge
        from sim_bridge import SimBridge
        bridge = SimBridge(mqtt_host, mqtt_port, asyncio.get_running_loop(), real_car)

    async def stop_bridge(_app):
        if bridge:
            bridge.close()

    async def launch_browser(_app):
        asyncio.get_running_loop().call_later(0.5, webbrowser.open, url)

    app.add_routes([web.get(path, show_page) for path in PAGE_FILES])
    app.router.add_get("/frames", analyze)
    add_chat_routes(app, beside_simulator=True)
    app.on_shutdown.append(close_connections)
    if mqtt_host:
        app.on_startup.append(start_bridge)
        app.on_cleanup.append(stop_bridge)
    if open_browser:
        app.on_startup.append(launch_browser)
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--model", type=Path, default=MODEL_PATH)
    parser.add_argument("--open", action="store_true", help="Open the browser at startup")
    parser.add_argument("--mqtt-host", default=os.environ.get("MQTT_HOST"),
                        help="Broker for the vision/car MQTT bridge, e.g. pi.local (off when unset)")
    parser.add_argument("--mqtt-port", type=int, default=int(os.environ.get("MQTT_PORT", "1883")))
    parser.add_argument("--real-car", action="store_true",
                        help="Drive the real ESP32: show its car/sensors and car/status, publish no simulated values")
    args = parser.parse_args()
    if args.real_car and not args.mqtt_host:
        parser.error("--real-car needs --mqtt-host")
    if not args.model.is_file():
        parser.error(f"Gesture model not found: {args.model}")
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    web.run_app(make_app(args.model, args.port, args.open, args.mqtt_host, args.mqtt_port, args.real_car), host="127.0.0.1", port=args.port,
                print=lambda message: print(message, flush=True))


if __name__ == "__main__":
    main()
