#!/bin/zsh
set -e

vision_dir="${0:A:h}"
preview_cache="$HOME/Library/Caches/iot-gesture-preview"
preview_python="$preview_cache/.venv/bin/python"
model_path="$vision_dir/gesture_recognizer.task"

if [[ ! -x "$preview_python" ]]; then
  mkdir -p "$preview_cache"
  python3 -m venv "$preview_cache/.venv"
fi

if ! "$preview_python" -c 'import aiohttp, cv2, mediapipe' >/dev/null 2>&1; then
  "$preview_python" -m pip install -r "$vision_dir/requirements-ui.txt"
fi

if [[ ! -f "$model_path" ]]; then
  curl -fL --retry 2 --max-time 60 \
    -o "$model_path.download" \
    https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
  mv "$model_path.download" "$model_path"
fi

if curl --silent --fail --max-time 1 http://127.0.0.1:8765/app.js | grep -q 'function displayCommand'; then
  open http://127.0.0.1:8765/
  exit 0
fi

exec "$preview_python" -B "$vision_dir/gesture_web.py" --open
