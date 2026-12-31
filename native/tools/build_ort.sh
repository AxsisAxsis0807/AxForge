#!/bin/bash
set -euo pipefail

ORT_SHA=f2c39fe2f838cf35ce7da92824f5a5e3ee6e88a7
ORT_TAG=v1.30.0
ARCH=arm64
DEPLOY=17.0
CONFIG=Release
SDK=iphoneos
VENDOR="$PWD/native/Vendor"
FRAMEWORK="$VENDOR/onnxruntime.framework"
BINARY="$FRAMEWORK/onnxruntime"
MANIFEST="$VENDOR/ORT-file-checksums.txt"

manifest() {
    python3 - "$VENDOR" <<'PYTHON'
import hashlib
from pathlib import Path
import sys

vendor = Path(sys.argv[1])
paths = list((vendor / "onnxruntime.framework").rglob("*"))
paths += [vendor / "ORT-LICENSE", vendor / "ORT-ThirdPartyNotices.txt"]
for path in sorted(paths):
    name = path.relative_to(vendor)
    if path.is_symlink():
        print(f"link {name} {path.readlink()}")
    elif path.is_file():
        with path.open("rb") as stream:
            print(f"{hashlib.file_digest(stream, 'sha256').hexdigest()}  {name}")
PYTHON
}

case "$1" in
    key)
        toolchain=$( { xcodebuild -version; xcrun --sdk "$SDK" --show-sdk-version
                       xcrun --sdk "$SDK" --show-sdk-build-version; } | tee /dev/stderr | shasum -a 256 | cut -d' ' -f1)
        script=$(shasum -a 256 "$0" | cut -d' ' -f1)
        echo "key=ort-ios-$ORT_SHA-$toolchain-$SDK-$ARCH-$DEPLOY-$CONFIG-$script" >> "$GITHUB_OUTPUT"
        ;;
    build)
        source="$RUNNER_TEMP/ort"
        rm -rf "$VENDOR" "$source" "$RUNNER_TEMP/ort-build"
        git clone --depth 1 --branch "$ORT_TAG" https://github.com/microsoft/onnxruntime.git "$source"
        test "$(git -C "$source" rev-parse HEAD)" = "$ORT_SHA"
        (
            cd "$source"
            git submodule update --init --recursive
            ./build.sh --config "$CONFIG" --build_dir "$RUNNER_TEMP/ort-build" --use_xcode \
                --ios --apple_sysroot "$SDK" --osx_arch "$ARCH" --apple_deploy_target "$DEPLOY" \
                --build_apple_framework --skip_tests --parallel 2
        )
        mkdir -p "$VENDOR"
        cp -R "$RUNNER_TEMP/ort-build/$CONFIG/$CONFIG-$SDK/onnxruntime.framework" "$VENDOR/"
        cp "$source/LICENSE" "$VENDOR/ORT-LICENSE"
        cp "$source/ThirdPartyNotices.txt" "$VENDOR/ORT-ThirdPartyNotices.txt"
        manifest > "$MANIFEST"
        ;;
    verify)
        test -s "$BINARY"
        test -s "$VENDOR/ORT-LICENSE"
        test -s "$VENDOR/ORT-ThirdPartyNotices.txt"
        manifest | diff - "$MANIFEST"
        test "$(lipo -archs "$BINARY")" = "$ARCH"
        tmp=$(mktemp -d)
        trap 'rm -rf "$tmp"' EXIT
        cat > "$tmp/probe.c" <<'C'
#include <onnxruntime/onnxruntime_c_api.h>
int main(void) { return OrtGetApiBase()->GetApi(ORT_API_VERSION) == 0; }
C
        xcrun --sdk "$SDK" clang -target "$ARCH-apple-ios$DEPLOY" \
            -isysroot "$(xcrun --sdk "$SDK" --show-sdk-path)" \
            -Wl,-fatal_warnings -F "$VENDOR" -framework onnxruntime "$tmp/probe.c" -o "$tmp/probe"
        ;;
    *) exit 2 ;;
esac
