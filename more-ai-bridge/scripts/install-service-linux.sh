#!/bin/bash
# Installs More AI Bridge as a systemd service

if [ "$EUID" -ne 0 ]; then 
  echo "Please run as root"
  exit 1
fi

cat << EOF > /etc/systemd/system/more-ai-bridge.service
[Unit]
Description=More AI Bridge Agent
After=network.target

[Service]
ExecStart=/usr/local/bin/more-ai-bridge
Restart=always
User=root
# Adjust User/Group as appropriate for your environment
# User=moreai
# Group=moreai

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable more-ai-bridge
systemctl start more-ai-bridge

echo "Service installed and started."
