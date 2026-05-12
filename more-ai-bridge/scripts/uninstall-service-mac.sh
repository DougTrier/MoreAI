#!/bin/bash
# Uninstalls More AI Bridge launchd service on macOS

if [ "$EUID" -ne 0 ]; then 
  echo "Please run as root (sudo)"
  exit 1
fi

PLIST_PATH="/Library/LaunchDaemons/com.trieros.moreaibridge.plist"

launchctl unload -w $PLIST_PATH
rm $PLIST_PATH
echo "Service uninstalled."
