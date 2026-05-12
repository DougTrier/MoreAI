#!/usr/bin/env bash
set -e
echo "Uninstalling more-ai-bridge service safely..."
systemctl stop more-ai-bridge || true
systemctl disable more-ai-bridge || true
rm -f /etc/systemd/system/more-ai-bridge.service
systemctl daemon-reload
rm -f /usr/local/bin/more-ai-bridge
echo "Service uninstalled safely. Note: Configs and logs in ~/.config/ and ~/.local/ are preserved."
