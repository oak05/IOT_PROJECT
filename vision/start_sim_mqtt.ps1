# Start the web simulator on Windows and bridge it to the Pi broker.
# Usage (from the project folder):  powershell -ExecutionPolicy Bypass -File vision\start_sim_mqtt.ps1 [-Broker pi.local]
param([string]$Broker = "pi.local")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root ".venv\Scripts\python.exe"
$model = Join-Path $PSScriptRoot "gesture_recognizer.task"

if (-not (Test-Path $python)) {
    python3.12 -m venv (Join-Path $root ".venv")
}
& $python -c "import aiohttp, cv2, mediapipe, paho.mqtt" 2>$null
if ($LASTEXITCODE -ne 0) {
    & $python -m pip install -r (Join-Path $PSScriptRoot "requirements-mqtt.txt")
}
if (-not (Test-Path $model)) {
    Invoke-WebRequest -OutFile $model `
        https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
}
& $python -B (Join-Path $PSScriptRoot "gesture_web.py") --open --mqtt-host $Broker
