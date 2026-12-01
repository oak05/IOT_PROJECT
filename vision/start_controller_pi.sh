#!/bin/bash
# Run controller.py on the Pi against the local broker, with the station sensors
# (real BH1750/PIR when wired, otherwise the module's fake values).
#
# Normally the controller runs as the systemd service iotcar-controller
# (deploy/iotcar-controller.service) and starts at boot. Do NOT start a second
# copy by hand; use:
#   sudo systemctl status iotcar-controller
#   sudo systemctl restart iotcar-controller
#   journalctl -u iotcar-controller -f
# This script restarts the service when it is installed, and only falls back to a
# manual background run (log in /tmp/controller.log) when it is not.
cd "$(dirname "$0")/.." || exit 1
if systemctl cat iotcar-controller >/dev/null 2>&1; then
    pkill -f "[n]ohup.*vision.controller"   # stray manual copy, if any
    sudo systemctl restart iotcar-controller
    sleep 2
    systemctl --no-pager --lines 3 status iotcar-controller
    exit
fi
pkill -f "[v]ision.controller" && sleep 0.5
setsid nohup python3 -u -m vision.controller --host 127.0.0.1 \
    --sensor-module station.station_sensors --log-rtt --vision-timeout-ms 350 --hold-ms 120 > /tmp/controller.log 2>&1 < /dev/null &
sleep 2
tail -3 /tmp/controller.log
