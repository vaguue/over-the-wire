import { LiveDevice } from './liveDevice.js';
import socket from './socket.js';
import { BpfFilter } from './bpfFilter.js';
import { LinkLayerType } from './enums.js';
import { createReadStream, createWriteStream, constants } from './pcapFile/index.js';
import { Packet } from './packet.js';
import { getArpTable } from './arp.js';
import { getRoutingTable } from './routing.js';
import { ifconfig } from '#lib/ifconfig';
import { getOpenPorts } from '#lib/ports';
import { getMac, permanentMac, setMac, randomMac } from '#lib/mac';
import { gatewayFor } from './gateway.js';
import converters from './converters.js';
import { SocketStream } from '#lib/socketStream';
import { ConnectionStream, ConnectionListener } from '#lib/connectionStream';
import { otw, Wire } from '#lib/wire';
import { BluetoothWire } from '#lib/bluetoothWire';
import { registerLayer } from '#lib/registry';
import { FilterBuilder } from '#lib/filter';
import { PacketBuilder } from '#lib/packetBuilder';
import { SocketBuilder } from '#lib/socketBuilder';
import { namespaces, protocols } from '#lib/protocols';
import { glob } from '#lib/addresses';
import { topology, Topology } from '#lib/topology/index';

/**
 * System-level utilities for network configuration, ARP tables, routing, and data conversions.
 * @module system
 */
const system = {
  ...converters,
  getArpTable,
  getRoutingTable,
  getOpenPorts,
  gatewayFor,
  getMac,
  permanentMac,
  setMac,
  randomMac,
};

const Pcap = {
  LiveDevice,
  createReadStream,
  createWriteStream,
  constants,
};

Object.assign(otw, {
  Pcap,
  socket,
  SocketStream,
  ConnectionStream,
  ConnectionListener,
  LinkLayerType,
  BpfFilter,
  Packet,
  PacketBuilder,
  FilterBuilder,
  SocketBuilder,
  Wire,
  BluetoothWire,
  registerLayer,
  protocols,
  system,
  ifconfig,
  glob,
  topology,
  Topology,
  pcap: Pcap,
  ...namespaces(),
});

export {
  otw,
  Pcap,
  socket,
  SocketStream,
  ConnectionStream,
  ConnectionListener,
  LinkLayerType,
  BpfFilter,
  Packet,
  PacketBuilder,
  FilterBuilder,
  SocketBuilder,
  Wire,
  BluetoothWire,
  registerLayer,
  protocols,
  system,
  ifconfig,
  glob,
  topology,
  Topology,
  Pcap as pcap,
};

export {
  ethernet,
  vlan,
  arp,
  ipv4,
  ipv6,
  icmp,
  icmpv6,
  tcp,
  udp,
  dns,
  dhcp,
  ntp,
  gre,
  loopback,
  payload,
  hcidirection,
  hci,
  hcicommand,
  hcievent,
  acl,
  l2cap,
  att,
  http,
  tls,
  mdns,
} from '#lib/protocols';

export default otw;
