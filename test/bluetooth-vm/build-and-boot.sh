set -e

if [ "$(uname -m)" != "aarch64" ]; then
  echo "This virtual machine was only put together for arm64 hosts, this one is $(uname -m)"
  exit 1
fi

rsync -a --delete --exclude /node_modules --exclude /build --exclude /build-standalone --exclude /.git --exclude /docs /src/ /app/
cd /app
npm install --ignore-scripts --no-audit --no-fund > /tmp/npm.log 2>&1 || (tail -20 /tmp/npm.log && exit 1)
CMAKE_BUILD_PARALLEL_LEVEL=$(nproc) CMAKE_POLICY_VERSION_MINIMUM=3.5 npx cmake-js build > /tmp/build.log 2>&1 || (grep -E "error" -A6 /tmp/build.log | head -60 && exit 1)

rm -rf /appdisk
mkdir -p /appdisk/build/Release /appdisk/vm
rsync -a --exclude /build /app/ /appdisk/
cp /app/build/Release/over-the-wire.node /appdisk/build/Release/
cp /vm/guest.sh /appdisk/vm/
mke2fs -q -t ext4 -L vmapp -d /appdisk /tmp/app.img 1G

timeout 900 qemu-system-aarch64 -M virt -cpu cortex-a72 -smp 2 -m 1536 -nographic -no-reboot -nic none \
  -kernel /kernel/vmlinuz -initrd /kernel/initrd.gz -append "console=ttyAMA0 panic=-1 loglevel=3" \
  -drive if=none,file=/kernel/root.img,format=raw,id=root,snapshot=on -device virtio-blk-device,drive=root \
  -drive if=none,file=/tmp/app.img,format=raw,id=app -device virtio-blk-device,drive=app 2>&1 | tr -d '\r' | tee /tmp/vm.log

grep -q "^VM-EXIT 0" /tmp/vm.log
