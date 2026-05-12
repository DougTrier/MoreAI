#!/bin/bash
# Installs More AI Bridge as a launchd service on macOS

if [ "$EUID" -ne 0 ]; then 
  echo "Please run as root (sudo)"
  exit 1
fi

PLIST_PATH="/Library/LaunchDaemons/com.trieros.moreaibridge.plist"

cat << EOF > $PLIST_PATH
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.trieros.moreaibridge</string>
    <key>ProgramArguments</key>
    <array>
        <string>/usr/local/bin/more-ai-bridge</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
</dict>
</plist>
EOF

launchctl load -w $PLIST_PATH
echo "Service installed and started."
