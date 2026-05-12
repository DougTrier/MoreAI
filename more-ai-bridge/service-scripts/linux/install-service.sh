#!/usr/bin/env bash
set -e
echo "Installing more-ai-bridge service (Requires Root)..."

# Ensure binary is in path
if [ -f "../../release/more-ai-bridge" ]; then
    cp ../../release/more-ai-bridge /usr/local/bin/
else
    # Try looking for an OS-specific build in release dir
    BIN=$(find ../../release -name "more-ai-bridge-linux*" | head -n 1)
    if [ -n "$BIN" ]; then
        cp "$BIN" /usr/local/bin/more-ai-bridge
        chmod +x /usr/local/bin/more-ai-bridge
    else
        echo "Could not find release binary. Build first."
        exit 1
    fi
fi

# Create unprivileged user
id -u more-ai &>/dev/null || useradd -r -s /bin/false more-ai

cp more-ai-bridge.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable more-ai-bridge
echo "Service more-ai-bridge installed."
