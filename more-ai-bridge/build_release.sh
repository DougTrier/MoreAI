#!/usr/bin/env bash
set -e

mkdir -p release
echo "Building more-ai-bridge release..."
cargo build --release

VERSION=$(cargo pkgid | cut -d# -f2 | cut -d: -f2)
if [ -z "$VERSION" ]; then
    VERSION=$(cargo pkgid | cut -d@ -f2)
fi

OS_NAME=$(uname -s | tr '[:upper:]' '[:lower:]')
ARCH_NAME=$(uname -m)

if [ "$OS_NAME" = "darwin" ]; then
    OS_NAME="macos"
fi

OUT_NAME="more-ai-bridge-${OS_NAME}-${ARCH_NAME}-v${VERSION}"
EXE_PATH="target/release/more-ai-bridge"

if [ -f "$EXE_PATH" ]; then
    cp "$EXE_PATH" "release/$OUT_NAME"
    cd release
    if command -v shasum &> /dev/null; then
        shasum -a 256 "$OUT_NAME" > "${OUT_NAME}.sha256"
    else
        sha256sum "$OUT_NAME" > "${OUT_NAME}.sha256"
    fi
    echo "Built $OS_NAME: release/$OUT_NAME"
    cd ..
else
    echo "Build failed, cannot find $EXE_PATH"
    exit 1
fi

echo "Build and packaging complete."
