#!/bin/bash
# Uninstalls More AI Bridge systemd service

if [ "$EUID" -ne 0 ]; then 
  echo "Please run as root"
  exit 1
fi

systemctl stop more-ai-bridge
systemctl disable more-ai-bridge
rm /etc/systemd/system/more-ai-bridge.service
systemctl daemon-reload

echo "Service uninstalled."
