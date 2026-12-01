#!/bin/sh
set -e

here=$(cd "$(dirname "$0")" && pwd)

docker build -q -t otw-bluetooth-vm "$here"
docker run --rm -v "$here/../..":/src:ro -v otw-bluetooth-vm-app:/app otw-bluetooth-vm
