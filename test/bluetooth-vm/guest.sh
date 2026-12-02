modprobe bluetooth
modprobe hci_vhci
btvirt -L -l2 > /tmp/btvirt.log 2>&1 &
sleep 2
mkdir -p /run/dbus /var/lib/dbus
dbus-uuidgen --ensure
dbus-daemon --system --fork
/usr/libexec/bluetooth/bluetoothd -n > /tmp/bluetoothd.log 2>&1 &
sleep 2

for index in 0 1; do
  script -qfc "btmgmt --index $index le on" /dev/null | tail -1
  script -qfc "btmgmt --index $index power on" /dev/null | tail -1
done

sleep 1
OTW_BLUETOOTH_VIRTUAL=1 node --test --test-timeout=120000 test/bluetoothLive.test.js test/bluetoothSocket.test.js test/bluetooth.test.js test/socket.test.js test/wireSocket.test.js > /tmp/tests.log 2>&1
grep -E "^# |^ok|^not ok|^    ok|^    not ok|error:|^# (tests|pass|fail)" /tmp/tests.log
grep -q "^# fail 0" /tmp/tests.log
