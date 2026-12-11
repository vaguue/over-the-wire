#!/bin/sh
set -eu

NODE_VERSION=22.23.2
NODE_SHA256=bbe768df8d5815d7fa76124052985332452e0a4742d39f32027550d1aab8f6fb
NODE_COMMIT=aa4c77582be995286fc6e00aaf530dc7ade102a9
DESTINATION="${1:-$PWD/libnode}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN)}"
ARCHIVE="node-v$NODE_VERSION.tar.xz"

case "$(uname -s)" in
  CYGWIN* | MINGW* | MSYS*) system="windows" ;;
  *) system="unix" ;;
esac

build_on_unix() {
  curl -sSfLO "https://nodejs.org/dist/v$NODE_VERSION/$ARCHIVE"

  if command -v sha256sum > /dev/null; then
    echo "$NODE_SHA256  $ARCHIVE" | sha256sum -c -
  else
    echo "$NODE_SHA256  $ARCHIVE" | shasum -a 256 -c -
  fi

  tar -xJf "$ARCHIVE"
  rm "$ARCHIVE"

  cd "node-v$NODE_VERSION"
  ./configure --enable-static --without-npm --without-corepack --with-intl=small-icu
  make -j"$JOBS"
}

build_on_windows() {
  rm -rf "node-v$NODE_VERSION"
  git clone --depth 1 --branch "v$NODE_VERSION" https://github.com/nodejs/node.git "node-v$NODE_VERSION"
  cd "node-v$NODE_VERSION"

  if [ "$(git rev-parse HEAD)" != "$NODE_COMMIT" ]; then
    echo "The v$NODE_VERSION tag of Node.js is not the commit $NODE_COMMIT" >&2
    exit 1
  fi

  cmd.exe //c "vcbuild.bat release x64 static small-icu nonpm nocorepack openssl-no-asm no-cctest"
}

mkdir -p "$DESTINATION"
cd "$DESTINATION"

if [ "$system" = "windows" ]; then
  if [ ! -f "node-v$NODE_VERSION/out/Release/node.exe" ]; then
    build_on_windows
  fi
elif [ ! -f "node-v$NODE_VERSION/out/Release/node" ]; then
  build_on_unix
fi

echo "$DESTINATION/node-v$NODE_VERSION"
