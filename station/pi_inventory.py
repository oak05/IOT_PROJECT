#!/usr/bin/env python3
"""pi_inventory.py — what the Gateway is connected to, and its own health → one flat dict for pi/inventory

snapshot(run) asks the OS through `run(command) -> text or None`. A reading whose command fails is left out
of the result: it is never reported as 0, so a broken reading cannot look like a healthy one.

ลองดูค่าบน Pi:  ~/venv/bin/python station/pi_inventory.py
"""
import json
import re
import subprocess

SERVICES = ["iotcar-pisensors", "iotcar-report", "iotcar-controller", "mosquitto"]
WIFI_IF = "wlan0"


def shell_run(command):
    """Run one command; None when it is missing, fails or hangs."""
    try:
        done = subprocess.run(command.split(), capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    # some commands (systemctl is-active) answer on stdout and also exit non-zero
    return done.stdout if done.returncode == 0 or done.stdout.strip() else None


def _number(pattern, text):
    found = re.search(pattern, text or "")
    return float(found.group(1)) if found else None


def _health(run):
    out = {}
    out["cpu_temp_c"] = _number(r"temp=([\d.]+)", run("vcgencmd measure_temp"))
    throttled = re.search(r"throttled=0x([0-9a-fA-F]+)", run("vcgencmd get_throttled") or "")
    if throttled:
        flags = int(throttled.group(1), 16)
        out["throttled"] = flags
        out["undervolt"] = flags & 1                     # bit 0 = under-voltage right now
    volts = _number(r"=([\d.]+)V", run("vcgencmd pmic_read_adc EXT5V_V"))
    out["ext5v_v"] = None if volts is None else round(volts, 2)

    ssid = re.search(r"GENERAL\.CONNECTION:(.+)", run(f"nmcli -t -f GENERAL.CONNECTION dev show {WIFI_IF}") or "")
    out["wifi_ssid"] = ssid.group(1).strip() if ssid and ssid.group(1).strip() != "--" else None
    # " wlan0: 0000   70.  -38.  -256 ..." → status, link quality, signal level (dBm)
    out["wifi_rssi_dbm"] = _number(rf"{WIFI_IF}:\s+\S+\s+\S+\s+(-?[\d.]+)", run("cat /proc/net/wireless"))

    out["load1"] = _number(r"^([\d.]+)", run("cat /proc/loadavg"))
    uptime = _number(r"^([\d.]+)", run("cat /proc/uptime"))
    out["uptime_s"] = None if uptime is None else int(uptime)
    meminfo = run("cat /proc/meminfo")
    total, free = _number(r"MemTotal:\s+(\d+)", meminfo), _number(r"MemAvailable:\s+(\d+)", meminfo)
    out["mem_used_pct"] = round(100 * (1 - free / total), 1) if total and free is not None else None
    out["disk_used_pct"] = _number(r"(\d+)%\s+/\s*$", run("df -P /"))
    return out


def _lines(text):
    return [line.strip() for line in text.splitlines() if line.strip()]


def _devices(run):
    out = {}
    neigh = run(f"ip -4 neigh show dev {WIFI_IF}")
    if neigh is not None:
        # "172.20.10.5 lladdr 80:b5:4e:c5:13:08 REACHABLE"; FAILED and INCOMPLETE entries have no lladdr
        peers = re.findall(r"^(\S+) lladdr (\S+) (?!FAILED|INCOMPLETE)\S+", neigh, re.M)
        peers.sort(key=lambda peer: [int(part) for part in peer[0].split(".")])
        out["wifi_peer_count"] = len(peers)
        out["wifi_peers"] = ", ".join(f"{ip} {mac}" for ip, mac in peers)

    usb = run("lsusb")
    if usb is not None:
        names = [re.sub(r"^Bus \d+ Device \d+: ID \S+\s*", "", line) for line in _lines(usb)
                 if not line.endswith("root hub")]
        out["usb_count"] = len(names)
        out["usb_devices"] = ", ".join(names)

    paired = run("bluetoothctl devices Paired")
    if paired is not None:
        names = [line.split(" ", 2)[2] for line in _lines(paired) if line.startswith("Device ") and line.count(" ") >= 2]
        out["bt_paired_count"] = len(names)
        out["bt_paired"] = ", ".join(names)
    connected = run("bluetoothctl devices Connected")
    if connected is not None:
        out["bt_connected_count"] = sum(1 for line in _lines(connected) if line.startswith("Device "))

    containers = run("docker ps -a --format {{.Names}}\\t{{.State}}")
    if containers is not None:
        states = [line.split("\t") for line in _lines(containers) if "\t" in line]
        out["containers_up"] = sum(1 for _, state in states if state == "running")
        out["containers_down"] = ", ".join(name for name, state in states if state != "running")

    services = run("systemctl is-active " + " ".join(SERVICES))
    if services is not None and len(_lines(services)) == len(SERVICES):
        down = [name for name, state in zip(SERVICES, _lines(services)) if state != "active"]
        out["services_down_count"] = len(down)
        out["services_down"] = ", ".join(down)
    return out


def snapshot(run=shell_run):
    out = {**_health(run), **_devices(run)}
    return {key: value for key, value in out.items() if value is not None}


if __name__ == "__main__":
    print(json.dumps(snapshot(), ensure_ascii=False, indent=1))
