FROM ubuntu:22.04 AS kernel
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends linux-image-generic > /dev/null \
  && mkdir /kernel \
  && cp /boot/vmlinuz-*-generic /kernel/vmlinuz

FROM node:22-bookworm-slim AS guest
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends kmod iproute2 bluez bluez-test-tools dbus libpcap0.8 procps > /dev/null \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir /app
COPY --from=kernel /lib/modules /lib/modules
COPY vm-init /sbin/vm-init
RUN chmod +x /sbin/vm-init

FROM node:22-bookworm-slim
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends cmake make g++ python3 libpcap-dev qemu-system-arm e2fsprogs rsync cpio busybox-static > /dev/null \
  && rm -rf /var/lib/apt/lists/*
COPY --from=kernel /kernel /kernel
COPY --from=kernel /lib/modules /kernel/modules
COPY initramfs-init /initramfs/init
RUN mkdir /initramfs/bin \
  && cp /bin/busybox /initramfs/bin/busybox \
  && cp /kernel/modules/*/kernel/drivers/block/virtio_blk.ko /initramfs/ \
  && chmod +x /initramfs/init \
  && (cd /initramfs && find . | cpio -o -H newc 2> /dev/null | gzip > /kernel/initrd.gz) \
  && rm -rf /kernel/modules /initramfs
RUN --mount=type=bind,from=guest,source=/,target=/guest mke2fs -q -t ext4 -L vmroot -d /guest /kernel/root.img 3G
COPY build-and-boot.sh guest.sh /vm/
CMD ["sh", "/vm/build-and-boot.sh"]
