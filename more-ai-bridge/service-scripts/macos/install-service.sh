#!/usr/bin/env bash
set -e
echo "Installing launchd plist (Requires Root)..."

# Ensure binary is in path
if [ -f "../../release/more-ai-bridge" ]; then
    cp ../../release/more-ai-bridge /usr/local/bin/
else
    # Try looking for an OS-specific build in release dir
    BIN=$(find ../../release -name "more-ai-bridge-macos*" | head -n 1)
    if [ -n "$BIN" ]; then
        cp "$BIN" /usr/local/bin/more-ai-bridge
        chmod +x /usr/local/bin/more-ai-bridge
    else
        echo "Could not find release binary. Build first."
        exit 1
    fi
fi

cp com.trieros.more-ai-bridge.plist /Library/LaunchDaemons/
mkdir -p /Library/Logs/more-ai-bridge
launchctl load -w /Library/LaunchDaemons/com.trieros.more-ai-bridge.plist
echo "Service more-ai-bridge installed."
