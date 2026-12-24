import { OsiModelLayers } from './osi.js';
import { IPProtocolTypes } from './enums.js';
import { makeLayer, attach, byPort } from './define.js';
import { lengthAfter } from '#lib/layers/mixins';
import { ephemeralPort } from '#lib/random';

const SOURCE_PORTS_OF_CLIENTS = {
  DHCP: 68,
  MDNS: 5353,
};

/**
 * UDP protocol layer
 * @class
 * @property {number} src - Source UDP port.
 * @property {number} dst - Destination UDP port.
 * @property {number} totalLength - Length in bytes of the UDP datagram (header + data).
 * @property {number} checksum - 16-bit checksum field for error-checking.
 * @implements {Layer}
 */
const UDP = (() => {
  const { Layer, proto } = makeLayer('UDP', `
    //@NE User Datagram Protocol, RFC 768. Datagrams between ports with no delivery guarantees. DNS, DHCP, NTP, NetBIOS Name Service, SSDP, Multicast DNS and LLMNR are recognised on their well-known ports.
    struct UDPHeader {
      // Source port. 68 before DHCP and 5353 before Multicast DNS; otherwise a random port from 49152 up when awaited.
      uint16_t src;
      // Destination port. The port of the layer that follows, when it has one: 53 for DNS, 67 for DHCP, 123 for NTP, 137 for NetBIOS Name Service, 1900 for SSDP, 5353 for Multicast DNS, 5355 for LLMNR.
      uint16_t dst;
      // Header plus data in bytes. Filled automatically.
      uint16_t totalLength;
      // Checksum over the datagram and the IP pseudo header. Filled automatically.
      uint16_t checksum;
    };
  `, {
    osi: OsiModelLayers.Transport,
  });

  // Well-known UDP port -> child layer name. Either source or destination
  // matches; destination wins when both match (typical client-to-server).
  const dispatcher = byPort({
    53: 'DNS',
    67: 'DHCP',
    68: 'DHCP',
    123: 'NTP',
    137: 'NBNS',
    1900: 'SSDP',
    5353: 'MDNS',
    5355: 'LLMNR',
  });

  attach.dispatch(proto, dispatcher);

  attach.checksum.pseudo(proto, IPProtocolTypes.UDP);

  attach.defaults(proto, {
    src: ($) => SOURCE_PORTS_OF_CLIENTS[$.next?.name] ?? 0,
    dst: dispatcher.reverseDefault(0),
    totalLength: ($) => $.length + lengthAfter($),
  });

  attach.whenAwaited(Layer, (data, { next }) => {
    if (data.src === undefined && SOURCE_PORTS_OF_CLIENTS[next] === undefined) {
      data.src = ephemeralPort();
    }
  });

  return Layer;
})();

attach.docs(UDP, {
  constants: [
    {
      title: 'Well-known ports',
      field: 'src, dst',
      values: {
        PORT_DISCARD: 9,
        PORT_DNS: 53,
        PORT_DHCP_SERVER: 67,
        PORT_DHCP_CLIENT: 68,
        PORT_NTP: 123,
        PORT_NBNS: 137,
        PORT_SSDP: 1900,
        PORT_MDNS: 5353,
        PORT_LLMNR: 5355,
      },
    },
  ],
  example: "wire.filter().udp({ port: udp.PORT_DNS })",
});

export { UDP };
export default { UDP };
