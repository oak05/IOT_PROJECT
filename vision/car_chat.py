"""Answer questions about the car's driving data with Gemini.

The data comes from two places: what the car logged to InfluxDB over the last few minutes, read with
fixed queries, and the numbers the simulator page collected for the run on screen.
"""

import asyncio
import csv
import json
import os

from aiohttp import ClientError, ClientSession, ClientTimeout, web


WINDOW_MINUTES = 15
MAX_QUESTION = 300
MAX_TURNS = 6
MAX_DRIVE_BYTES = 4000

NUMBER_FIELDS = {
    "car/cmd": ("v", "steer"),
    "car/sensors": ("dist_cm", "tilt", "temp_c"),
    "station/env": ("lux",),
}
TRUE_FIELDS = {"car/status": ("brake",), "car/sensors": ("crash",)}
LABEL_FIELDS = {"vision/gesture": ("g",), "car/cmd": ("mode",)}
LATEST_FIELDS = {"station/env": ("armed", "low_light", "pir"), "car/status": ("state",)}

SYSTEM = f"""You answer questions about a gesture-controlled IoT car for the students who built it.
Answer only from the JSON data in the latest message. If the data does not cover the question, say
which data is missing instead of guessing. Reply in the language of the question, in plain text
without markdown, in at most three short sentences, and include the numbers you used with units.

"influx" holds what the car logged to InfluxDB in the last {WINDOW_MINUTES} minutes, keyed by MQTT
topic and field. It is null when the database is not connected and has an "error" when the query failed.
- numbers: mean, min, max, last and count of numeric fields.
  car/cmd v is the speed command from -1 (full reverse) to 1 (full forward); steer is -1 (left) to 1 (right).
  car/cmd is sent 15 times a second, so count / 15 is roughly the seconds of driving commands.
  car/sensors dist_cm is the distance to the obstacle ahead in centimetres, tilt is in degrees,
  temp_c is the motor temperature in Celsius. station/env lux is the room light at the gateway.
- true_counts: how many messages had the flag set. car/status brake counts automatic brake
  activations; car/sensors crash counts crash-sensor hits.
- labels: how many messages carried each value. vision/gesture g is the recognised hand gesture per
  camera frame; car/cmd mode is drive, reverse or stop.
- latest: the newest value of each station and status flag (armed means driving is allowed).

"drive" holds the run on the simulator page: "current" is the run on screen and "previous" the one
before it. seconds is driving time, meters is distance, top_kmh is top speed, goal_meters is the
distance left to the goal, commands maps each command to how many times it was given and for how many
seconds, and stops counts automatic stops by cause (braking = automatic brake before an obstacle,
pedestrian = waiting at a crossing, curb and bump = collisions, timeout = command signal lost)."""


class ChatError(Exception):
    """A failure with a message the page can show as it is."""


def settings():
    env = os.environ.get
    return {
        "key": env("GEMINI_API_KEY", ""),
        "model": env("GEMINI_MODEL", "gemini-3.5-flash-lite"),
        "api": env("GEMINI_API_URL", "https://generativelanguage.googleapis.com/v1beta").rstrip("/"),
        "influx_url": env("INFLUX_URL", "").rstrip("/"),
        "influx_token": env("INFLUX_TOKEN", ""),
        "influx_org": env("INFLUX_ORG", ""),
        "influx_bucket": env("INFLUX_BUCKET", "car"),
    }


def influx_ready(config):
    return all(config[name] for name in ("influx_url", "influx_token", "influx_org"))


def pick(fields):
    """Flux filter for a {topic: field names} table."""
    topics = []
    for topic, names in fields.items():
        wanted = " or ".join(f'r._field == "{name}"' for name in names)
        topics.append(f'(r.topic == "{topic}" and ({wanted}))')
    return " or ".join(topics)


def queries(bucket):
    source = f'from(bucket: "{bucket}") |> range(start: -{WINDOW_MINUTES}m) |> filter(fn: (r) => '
    by_field = ' |> group(columns: ["topic", "_field"])'
    keep = ' |> keep(columns: ["topic", "_field", "_value"])'
    numbers = source + pick(NUMBER_FIELDS) + ")" + by_field
    plans = {name: numbers + f" |> {name}()" + keep for name in ("mean", "min", "max", "last", "count")}
    plans["true"] = (source + pick(TRUE_FIELDS) + ") |> filter(fn: (r) => r._value == true)"
                     + by_field + " |> count()" + keep)
    plans["labels"] = (source + pick(LABEL_FIELDS) + ') |> duplicate(column: "_value", as: "label")'
                       ' |> group(columns: ["topic", "_field", "label"]) |> count()'
                       ' |> keep(columns: ["topic", "_field", "label", "_value"])')
    plans["latest"] = source + pick(LATEST_FIELDS) + ")" + by_field + " |> last()" + keep
    return plans


def rows(text):
    """Rows of an InfluxDB CSV reply. Each table starts with its own header after a blank line."""
    found = []
    for table in text.replace("\r\n", "\n").split("\n\n"):
        found += csv.DictReader(table.strip().splitlines())
    return found


def number(text):
    try:
        value = round(float(text), 2)
    except ValueError:
        return text
    return int(value) if value.is_integer() else value


async def run_query(http, config, flux):
    async with http.post(
        config["influx_url"] + "/api/v2/query",
        params={"org": config["influx_org"]},
        headers={"Authorization": "Token " + config["influx_token"], "Accept": "application/csv"},
        json={"query": flux, "type": "flux", "dialect": {"annotations": [], "header": True}},
        timeout=ClientTimeout(total=6),
    ) as reply:
        text = await reply.text()
        if reply.status != 200:
            raise ChatError(f"InfluxDB ตอบ {reply.status}: {text[:160]}")
        return rows(text)


async def car_facts(http, config):
    """Summary of the last minutes of car data, or the reason it could not be read."""
    plans = queries(config["influx_bucket"])
    replies = await asyncio.gather(*(run_query(http, config, flux) for flux in plans.values()),
                                   return_exceptions=True)
    facts = {"minutes": WINDOW_MINUTES, "numbers": {}, "true_counts": {}, "labels": {}, "latest": {}}
    problems = []
    for name, reply in zip(plans, replies):
        if isinstance(reply, ChatError):
            problems.append(str(reply))
            continue
        if isinstance(reply, (ClientError, asyncio.TimeoutError)):
            problems.append(f"ต่อ {config['influx_url']} ไม่ได้ ({type(reply).__name__})")
            continue
        if isinstance(reply, BaseException):
            raise reply
        for row in reply:
            field = f'{row["topic"]} {row["_field"]}'
            value = number(row["_value"])
            if name == "true":
                facts["true_counts"][field] = value
            elif name == "labels":
                facts["labels"].setdefault(field, {})[row["label"]] = value
            elif name == "latest":
                facts["latest"][field] = value
            else:
                facts["numbers"].setdefault(field, {})[name] = value
    if len(problems) == len(plans):
        return {"error": "อ่าน InfluxDB ไม่ได้: " + problems[0]}
    if not any(facts[part] for part in ("numbers", "true_counts", "labels", "latest")):
        facts["note"] = f"No car data was logged in the last {WINDOW_MINUTES} minutes."
    return facts


async def ask_gemini(http, config, question, turns, facts):
    contents = [{"role": "model" if turn["role"] == "model" else "user", "parts": [{"text": turn["text"]}]}
                for turn in turns]
    data = json.dumps(facts, ensure_ascii=False)
    contents.append({"role": "user", "parts": [{"text": f"Data:\n{data}\n\nQuestion: {question}"}]})
    try:
        async with http.post(
            f'{config["api"]}/models/{config["model"]}:generateContent',
            headers={"x-goog-api-key": config["key"]},
            json={"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": contents},
            timeout=ClientTimeout(total=30),
        ) as reply:
            body = await reply.json(content_type=None)
            status = reply.status
    except (ClientError, asyncio.TimeoutError, ValueError) as error:
        raise ChatError(f"ต่อ Gemini ไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่ ({type(error).__name__})")
    if status != 200:
        detail = (body.get("error") or {}).get("message", "") if isinstance(body, dict) else ""
        reason = {
            400: "Gemini ไม่รับคำขอนี้ ตรวจว่า GEMINI_API_KEY ถูกต้อง",
            401: "GEMINI_API_KEY ใช้ไม่ได้ สร้าง key ใหม่ที่ Google AI Studio",
            403: "GEMINI_API_KEY ไม่มีสิทธิ์ใช้รุ่นนี้",
            404: f'ไม่พบรุ่น {config["model"]} ตั้ง GEMINI_MODEL เป็นรุ่นที่ key นี้ใช้ได้',
            429: "ใช้ Gemini ครบโควตาแล้ว รอสักครู่แล้วถามใหม่",
        }.get(status, f"Gemini ตอบ {status}")
        raise ChatError(f"{reason} ({detail[:160]})" if detail else reason)
    parts = ((body.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
    answer = "".join(part.get("text", "") for part in parts if not part.get("thought")).strip()
    if not answer:
        raise ChatError("Gemini ไม่ได้ส่งคำตอบกลับมา ลองถามใหม่อีกครั้ง")
    return answer


def add_chat_routes(app, origins):
    """Serve GET /chat (what is connected) and POST /chat (ask a question)."""

    async def open_http(app):
        app["chat_http"] = ClientSession()
        yield
        await app["chat_http"].close()

    def check_origin(request):
        origin = request.headers.get("Origin")
        if origin not in origins or origin != f"http://{request.host}":
            raise web.HTTPForbidden()

    async def status(_request):
        config = settings()
        return web.json_response({"gemini": bool(config["key"]), "influx": influx_ready(config),
                                  "minutes": WINDOW_MINUTES})

    async def ask(request):
        check_origin(request)
        config = settings()
        try:
            body = await request.json()
            question = body["question"].strip()
            turns = [{"role": turn["role"], "text": turn["text"][:1200]} for turn in body.get("turns", [])]
            drive = body.get("drive")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise web.HTTPBadRequest(text="Expected a question")
        if not question or len(question) > MAX_QUESTION or len(json.dumps(drive)) > MAX_DRIVE_BYTES:
            raise web.HTTPBadRequest(text="Question is empty or too long")
        if not config["key"]:
            return web.json_response({"error": "ยังไม่ได้ตั้ง GEMINI_API_KEY ให้เซิร์ฟเวอร์"}, status=503)
        http = request.app["chat_http"]
        influx = await car_facts(http, config) if influx_ready(config) else None
        try:
            answer = await ask_gemini(http, config, question, turns[-MAX_TURNS:],
                                      {"influx": influx, "drive": drive})
        except ChatError as error:
            return web.json_response({"error": str(error)}, status=502)
        return web.json_response({"answer": answer, "influx": bool(influx) and "error" not in influx,
                                  "influx_error": (influx or {}).get("error")})

    app.cleanup_ctx.append(open_http)
    app.router.add_get("/chat", status)
    app.router.add_post("/chat", ask)
