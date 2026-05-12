#!/usr/bin/env bash
set -e
echo "Uninstalling more-ai-bridge service safely..."
launchctl stop com.trieros.more-ai-bridge || true
launchctl unload -w /Library/LaunchDaemons/com.trieros.more-ai-bridge.plist || true
rm -f /Library/LaunchDaemons/com.trieros.more-ai-bridge.plist
rm -f /usr/local/bin/more-ai-bridge
echo "Service uninstalled safely. Note: Configs and logs are preserved."
