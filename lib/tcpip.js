import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';

import { Packet } from '#lib/packet';
import { LinkLayerType } from '#lib/enums';
import { randomUint32 } from '#lib/random';
import { tcp } from '#lib/protocols';

const IPV4_PACKET = { linktype: LinkLayerType.LINKTYPE_IPV4 };
const IPV4_AND_TCP_HEADERS = 40;
const IPV4_AND_UDP_HEADERS = 28;
const DEFAULT_MTU = 1500;
const DEFAULT_RECEIVE_BUFFER = 256 * 1024;
const DEFAULT_SEND_BUFFER = 256 * 1024;
const MSS_WHEN_NOT_OFFERED = 536;
const TIME_TO_LIVE = 64;
const LARGEST_WINDOW_FIELD = 0xffff;
const LARGEST_WINDOW_SCALE = 14;
const SEGMENTS_IN_THE_FIRST_FLIGHT = 10;
const SEGMENTS_AFTER_A_LOSS = 2;
const LARGEST_FLIGHT = 512 * 1024;
const DUPLICATES_BEFORE_RETRANSMISSION = 3;
const FIRST_RETRANSMISSION_MS = 200;
const LONGEST_RETRANSMISSION_MS = 5000;
const RETRANSMISSIONS_BEFORE_GIVING_UP = 8;
const PATIENCE_WITH_AN_UNANSWERED_REQUEST_MS = 30000;
const NOTHING = Buffer.alloc(0);

const advance = (sequence, count) => {
  return (sequence + count) >>> 0;
};

const distance = (from, to) => {
  return (to - from) | 0;
};

const keyOf = (src, dst) => {
  return `${src.ip}:${src.port}>${dst.ip}:${dst.port}`;
};

const scaleFor = (bytes) => {
  let scale = 0;

  while (scale < LARGEST_WINDOW_SCALE && bytes >> scale > LARGEST_WINDOW_FIELD) {
    scale++;
  }

  return scale;
};

const optionOf = (segment, type) => {
  return (segment.options ?? []).find(option => option.type === type)?.value ?? null;
};

const failure = (code, message) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

class Outbox {
  constructor() {
    this.chunks = [];
    this.consumed = 0;
    this.length = 0;
  }

  append(chunk) {
    this.chunks.push(chunk);
    this.length += chunk.length;
  }

  acknowledge(count) {
    let left = count;

    this.length -= count;

    while (left > 0) {
      const available = this.chunks[0].length - this.consumed;

      if (left < available) {
        this.consumed += left;
        return;
      }

      left -= available;
      this.consumed = 0;
      this.chunks.shift();
    }
  }

  read(offset, size) {
    const parts = [];
    let skip = offset + this.consumed;
    let left = size;

    for (const chunk of this.chunks) {
      if (left === 0) {
        break;
      }

      if (skip >= chunk.length) {
        skip -= chunk.length;
        continue;
      }

      const part = chunk.subarray(skip, skip + left);

      parts.push(part);
      left -= part.length;
      skip = 0;
    }

    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }
}

/**
 * A TCP connection that the system opened to an address routed to the device.
 * It is a request until accept() or refuse() is called, then a byte stream.
 * @class
 * @extends stream.Duplex
 * @property {{ip: string, port: number}} src Who connects.
 * @property {{ip: string, port: number}} dst Where it connects to.
 */
class Connection extends Duplex {
  constructor(stack, { src, dst, segment }) {
    super({ allowHalfOpen: true, readableHighWaterMark: stack.receiveBuffer });

    const offeredMss = optionOf(segment, tcp.OPTION_MSS);
    const offeredScale = optionOf(segment, tcp.OPTION_WINDOW_SCALE);

    this.stack = stack;
    this.src = src;
    this.dst = dst;
    this.key = keyOf(src, dst);
    this.phase = 'requested';
    this.mss = Math.min(offeredMss === null ? MSS_WHEN_NOT_OFFERED : offeredMss.readUInt16BE(0), stack.mtu - IPV4_AND_TCP_HEADERS);
    this.scales = offeredScale !== null;
    this.peerScale = offeredScale === null ? 0 : Math.min(offeredScale[0], LARGEST_WINDOW_SCALE);
    this.scale = this.scales ? scaleFor(stack.receiveBuffer) : 0;
    this.peerWindow = segment.windowSize;
    this.receiveNext = advance(segment.seq, 1);
    this.initialSequence = randomUint32();
    this.sendUnacknowledged = this.initialSequence;
    this.sendNext = this.initialSequence;
    this.sendHighest = this.initialSequence;
    this.outbox = new Outbox();
    this.congestionWindow = SEGMENTS_IN_THE_FIRST_FLIGHT * this.mss;
    this.advertised = 0;
    this.acknowledgementOwed = false;
    this.duplicates = 0;
    this.retransmissions = 0;
    this.timer = setTimeout(() => {
      this.refuse();
    }, PATIENCE_WITH_AN_UNANSWERED_REQUEST_MS);
    this.finWanted = false;
    this.finSent = false;
    this.finAcknowledged = false;
    this.finReceived = false;
    this.settleWrite = null;
    this.settleFinal = null;
    this.bytesReceived = 0;
    this.bytesSent = 0;
  }

  /**
   * Complete the handshake.
   * @returns {Connection} The connection, now a stream of its bytes.
   */
  accept() {
    if (this.phase !== 'requested') {
      return this;
    }

    this.phase = 'opening';
    this.sendNext = advance(this.initialSequence, 1);
    this.sendHighest = this.sendNext;
    this.offer();
    this.schedule();

    return this;
  }

  /**
   * Answer with a reset, as a closed port does.
   */
  refuse() {
    this.destroy();
  }

  window() {
    return Math.max(0, this.stack.receiveBuffer - this.readableLength);
  }

  windowField() {
    const field = Math.min(this.window() >> this.scale, LARGEST_WINDOW_FIELD);

    this.advertised = field << this.scale;

    return field;
  }

  offer() {
    const options = [{ type: tcp.OPTION_MSS, value: Buffer.from([(this.stack.mtu - IPV4_AND_TCP_HEADERS) >> 8, (this.stack.mtu - IPV4_AND_TCP_HEADERS) & 0xff]) }];

    if (this.scales) {
      options.push({ type: tcp.OPTION_WINDOW_SCALE, value: Buffer.from([this.scale]) });
    }

    this.stack.segment(this, {
      seq: this.initialSequence,
      ack: this.receiveNext,
      flags: { syn: 1, ack: 1 },
      windowSize: Math.min(this.window(), LARGEST_WINDOW_FIELD),
      options,
    });
  }

  transmit({ seq, data = NOTHING, flags = {} }) {
    this.acknowledgementOwed = false;

    this.stack.segment(this, {
      seq,
      ack: this.receiveNext,
      flags: { ack: 1, ...flags },
      windowSize: this.windowField(),
      data,
    });
  }

  acknowledge() {
    this.transmit({ seq: this.sendNext });
  }

  owe() {
    if (this.acknowledgementOwed) {
      return;
    }

    this.acknowledgementOwed = true;

    setImmediate(() => {
      if (this.acknowledgementOwed && this.phase === 'open') {
        this.acknowledge();
      }
    });
  }

  schedule() {
    clearTimeout(this.timer);

    const delay = Math.min(FIRST_RETRANSMISSION_MS * 2 ** this.retransmissions, LONGEST_RETRANSMISSION_MS);

    this.timer = setTimeout(() => {
      this.timer = null;
      this.retransmit();
    }, delay);
  }

  retransmit() {
    this.retransmissions++;

    if (this.retransmissions > RETRANSMISSIONS_BEFORE_GIVING_UP) {
      this.destroy(failure('ETIMEDOUT', `${this.src.ip}:${this.src.port} stopped answering`));
      return;
    }

    if (this.phase === 'opening') {
      this.offer();
      this.schedule();
      return;
    }

    this.congestionWindow = Math.max(SEGMENTS_AFTER_A_LOSS * this.mss, this.congestionWindow >> 1);
    this.sendNext = this.sendUnacknowledged;
    this.finSent = false;

    if (this.peerWindow === 0 && this.outbox.length > 0) {
      this.transmit({ seq: this.sendNext, data: this.outbox.read(0, 1) });
      this.sendNext = advance(this.sendNext, 1);
      this.schedule();
      return;
    }

    this.flush();
  }

  flush() {
    if (this.phase !== 'open') {
      return;
    }

    let inFlight = Math.min(distance(this.sendUnacknowledged, this.sendNext), this.outbox.length);

    while (true) {
      const unsent = this.outbox.length - inFlight;
      const room = Math.min(this.peerWindow, this.congestionWindow) - inFlight;

      if (unsent <= 0 || room <= 0) {
        break;
      }

      const size = Math.min(this.mss, unsent, room);

      this.transmit({ seq: this.sendNext, data: this.outbox.read(inFlight, size), flags: { psh: size === unsent ? 1 : 0 } });
      this.sendNext = advance(this.sendNext, size);
      this.bytesSent += size;
      inFlight += size;
    }

    if (this.finWanted && !this.finSent && inFlight === this.outbox.length) {
      this.transmit({ seq: this.sendNext, flags: { fin: 1 } });
      this.sendNext = advance(this.sendNext, 1);
      this.finSent = true;
    }

    if (distance(this.sendHighest, this.sendNext) > 0) {
      this.sendHighest = this.sendNext;
    }

    const waiting = this.outbox.length > 0 || (this.finSent && !this.finAcknowledged);

    if (waiting && this.timer === null) {
      this.schedule();
    }
  }

  acknowledged(segment, dataLength) {
    if (distance(segment.ack, this.sendHighest) < 0) {
      this.acknowledge();
      return;
    }

    const count = distance(this.sendUnacknowledged, segment.ack);
    const window = segment.windowSize * 2 ** this.peerScale;

    this.retransmissions = 0;

    if (count > 0) {
      const dataCount = Math.min(count, this.outbox.length);

      if (count > dataCount && this.finWanted) {
        this.finAcknowledged = true;
        this.finSent = true;
      }

      this.outbox.acknowledge(dataCount);
      this.sendUnacknowledged = segment.ack;

      if (distance(this.sendNext, segment.ack) > 0) {
        this.sendNext = segment.ack;
      }

      this.duplicates = 0;
      this.congestionWindow = Math.min(LARGEST_FLIGHT, this.congestionWindow + dataCount);
      clearTimeout(this.timer);
      this.timer = null;
      this.release();
    }
    else if (dataLength === 0 && !segment.fin && window === this.peerWindow && this.outbox.length > 0) {
      this.duplicates++;

      if (this.duplicates === DUPLICATES_BEFORE_RETRANSMISSION) {
        this.transmit({ seq: this.sendUnacknowledged, data: this.outbox.read(0, Math.min(this.mss, this.outbox.length)) });
      }
    }

    this.peerWindow = window;
  }

  release() {
    if (this.settleWrite !== null && this.outbox.length < this.stack.sendBuffer) {
      const settle = this.settleWrite;

      this.settleWrite = null;
      settle();
    }

    if (this.finAcknowledged && this.settleFinal !== null) {
      const settle = this.settleFinal;

      this.settleFinal = null;
      settle();
    }
  }

  take(segment, data) {
    const fin = segment.fin;

    if (data.length === 0 && !fin) {
      return;
    }

    const offset = distance(this.receiveNext, segment.seq);

    if (this.finReceived || offset > 0 || -offset > data.length) {
      this.acknowledge();
      return;
    }

    const fresh = data.subarray(-offset, -offset + this.window());
    const whole = fresh.length === data.length + offset;

    if (fresh.length > 0) {
      this.receiveNext = advance(this.receiveNext, fresh.length);
      this.bytesReceived += fresh.length;
      this.push(fresh);
    }

    if (fin && whole) {
      this.receiveNext = advance(this.receiveNext, 1);
      this.finReceived = true;
      this.push(null);
      this.acknowledge();
    }
    else if (whole) {
      this.owe();
    }
    else {
      this.acknowledge();
    }
  }

  receive(segment, data) {
    if (segment.rst) {
      const accepted = this.phase !== 'requested';

      this.phase = 'closed';
      this.destroy(accepted ? failure('ECONNRESET', `${this.src.ip}:${this.src.port} reset the connection`) : null);
      return;
    }

    if (segment.syn) {
      if (this.phase === 'opening') {
        this.offer();
      }
      else if (this.phase === 'open') {
        this.acknowledge();
      }

      return;
    }

    if (this.phase === 'requested' || !segment.acknowledges) {
      return;
    }

    if (this.phase === 'opening') {
      if (segment.ack !== this.sendNext) {
        return;
      }

      this.phase = 'open';
      this.sendUnacknowledged = segment.ack;
      this.peerWindow = segment.windowSize * 2 ** this.peerScale;
      this.retransmissions = 0;
      clearTimeout(this.timer);
      this.timer = null;
    }
    else {
      this.acknowledged(segment, data.length);
    }

    this.take(segment, data);
    this.flush();
    this.settle();
  }

  settle() {
    if (this.finAcknowledged && this.finReceived && this.phase === 'open') {
      this.phase = 'closed';
      clearTimeout(this.timer);
      this.timer = null;
      this.stack.forget(this);
    }
  }

  _read() {
    queueMicrotask(() => {
      if (this.phase === 'open' && this.window() - this.advertised >= this.stack.receiveBuffer / 2) {
        this.acknowledge();
      }
    });
  }

  _write(chunk, encoding, callback) {
    this.outbox.append(chunk);
    this.flush();

    if (this.outbox.length < this.stack.sendBuffer) {
      callback();
    }
    else {
      this.settleWrite = callback;
    }
  }

  _final(callback) {
    if (this.phase === 'closed') {
      callback();
      return;
    }

    this.finWanted = true;
    this.settleFinal = callback;
    this.flush();
  }

  _destroy(err, callback) {
    clearTimeout(this.timer);
    this.timer = null;

    if (this.phase === 'requested') {
      this.stack.segment(this, { seq: 0, ack: this.receiveNext, flags: { rst: 1, ack: 1 }, windowSize: 0 });
    }
    else if (this.phase !== 'closed') {
      this.stack.segment(this, { seq: this.sendNext, ack: this.receiveNext, flags: { rst: 1, ack: 1 }, windowSize: 0 });
    }

    this.phase = 'closed';
    this.stack.forget(this);
    callback(err);
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<Connection ${this.src.ip}:${this.src.port} > ${this.dst.ip}:${this.dst.port} | ${this.phase}>`;
  }
}

/**
 * TCP and UDP of IPv4 in this process, on top of a device that carries IP packets.
 * It answers for every address: whatever the system routes to the device is accepted here.
 *
 * Emits `connection` with a Connection for every TCP connection the system opens,
 * and `datagram` with `{ src, dst, data }` for every UDP datagram.
 * A connection that nobody listens for is refused.
 * @class
 * @extends EventEmitter
 */
class Tcpip extends EventEmitter {
  /**
   * @param {stream.Duplex} device A stream of IP packets, e.g. wire.tun().
   * @param {object} [options]
   * @param {number} [options.mtu=1500] Largest packet of the device.
   * @param {number} [options.receiveBuffer=262144] Bytes a connection holds for a reader that is behind.
   * @param {number} [options.sendBuffer=262144] Bytes a connection holds for a peer that is behind.
   */
  constructor(device, { mtu = DEFAULT_MTU, receiveBuffer = DEFAULT_RECEIVE_BUFFER, sendBuffer = DEFAULT_SEND_BUFFER } = {}) {
    super();

    this.device = device;
    this.mtu = mtu;
    this.receiveBuffer = receiveBuffer;
    this.sendBuffer = sendBuffer;
    this.connections = new Map();
    this.malformed = 0;
    this.oversized = 0;

    this.onPacket = (packet) => {
      this.receive(packet);
    };

    this.onClose = () => {
      this.close();
    };

    this.device.on('data', this.onPacket);
    this.device.once('close', this.onClose);
  }

  read(packet) {
    const ip = packet.layers.IPv4;

    if (ip === undefined || ip.isFragment) {
      return null;
    }

    const body = packet.buffer.subarray(ip.length, ip.totalLength);
    const { TCP: segment, UDP: datagram } = packet.layers;

    if (segment !== undefined) {
      const syn = segment.synFlag === 1;

      return {
        protocol: 'tcp',
        src: { ip: ip.src, port: segment.src },
        dst: { ip: ip.dst, port: segment.dst },
        seq: segment.seq,
        ack: segment.ack,
        syn,
        fin: segment.finFlag === 1,
        rst: segment.rstFlag === 1,
        acknowledges: segment.ackFlag === 1,
        windowSize: segment.windowSize,
        options: syn ? Array.from(segment.options) : [],
        data: body.subarray(segment.length),
      };
    }

    if (datagram !== undefined) {
      return {
        protocol: 'udp',
        src: { ip: ip.src, port: datagram.src },
        dst: { ip: ip.dst, port: datagram.dst },
        data: body.subarray(datagram.length),
      };
    }

    return null;
  }

  receive(packet) {
    let received = null;

    try {
      received = this.read(packet);
    }
    catch (err) {
      this.malformed++;
    }

    if (received?.protocol === 'tcp') {
      this.receiveSegment(received);
    }
    else if (received?.protocol === 'udp') {
      this.emit('datagram', { src: received.src, dst: received.dst, data: received.data });
    }
  }

  receiveSegment(segment) {
    const { src, dst, data } = segment;
    const known = this.connections.get(keyOf(src, dst));

    if (known !== undefined) {
      known.receive(segment, data);
      return;
    }

    if (segment.rst) {
      return;
    }

    if (segment.syn && !segment.acknowledges && this.listenerCount('connection') > 0) {
      const connection = new Connection(this, { src, dst, segment });

      this.connections.set(connection.key, connection);
      this.emit('connection', connection);
      return;
    }

    if (segment.acknowledges) {
      this.segment({ src, dst }, { seq: segment.ack, ack: 0, flags: { rst: 1 }, windowSize: 0 });
    }
    else {
      this.segment({ src, dst }, { seq: 0, ack: advance(segment.seq, data.length + Number(segment.syn) + Number(segment.fin)), flags: { rst: 1, ack: 1 }, windowSize: 0 });
    }
  }

  segment({ src, dst }, { seq, ack, flags, windowSize, options = [], data = NOTHING }) {
    if (this.device.destroyed) {
      return;
    }

    const packet = new Packet({ iface: IPV4_PACKET })
      .ipv4({ src: dst.ip, dst: src.ip, timeToLive: TIME_TO_LIVE })
      .tcp({ src: dst.port, dst: src.port, seq, ack, flags, windowSize, options });

    this.device.write(data.length > 0 ? packet.payload({ data }) : packet);
  }

  /**
   * Send a UDP datagram to the system.
   * @param {object} datagram
   * @param {{ip: string, port: number}} datagram.src Who the datagram is from.
   * @param {{ip: string, port: number}} datagram.dst Who receives it.
   * @param {Buffer} datagram.data
   * @returns {boolean} false when the datagram does not fit into one packet and was not sent.
   */
  send({ src, dst, data }) {
    if (this.device.destroyed) {
      return false;
    }

    if (data.length > this.mtu - IPV4_AND_UDP_HEADERS) {
      this.oversized++;
      return false;
    }

    const packet = new Packet({ iface: IPV4_PACKET })
      .ipv4({ src: src.ip, dst: dst.ip, timeToLive: TIME_TO_LIVE })
      .udp({ src: src.port, dst: dst.port });

    this.device.write(data.length > 0 ? packet.payload({ data }) : packet);

    return true;
  }

  forget(connection) {
    if (this.connections.get(connection.key) === connection) {
      this.connections.delete(connection.key);
    }
  }

  /**
   * Reset every connection and stop reading the device. The device stays open. Closing the device does the same.
   */
  close() {
    this.device.off('data', this.onPacket);
    this.device.off('close', this.onClose);

    for (const connection of [...this.connections.values()]) {
      connection.destroy();
    }
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<Tcpip ${this.connections.size} connection(s)>`;
  }
}

export { Tcpip, Connection };
export default { Tcpip, Connection };
