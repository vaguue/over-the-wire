import { Duplex } from 'node:stream';

import socket from '#lib/socket';
import { Packet } from '#lib/packet';
import { PacketBuilder } from '#lib/packetBuilder';
import { LinkLayerType } from '#lib/enums';
import { TimeStamp } from '#lib/timestamp';
import { installExpect } from '#lib/expect';

const { Socket, SockAddr } = socket;

const PAYLOAD_WITHOUT_HEADERS = LinkLayerType.LINKTYPE_USER0;

const linktypeDeliveredBy = ({ domain, type }) => {
  if (domain === socket.AF_INET && type === socket.SOCK_RAW) {
    return LinkLayerType.LINKTYPE_IPV4;
  }

  return PAYLOAD_WITHOUT_HEADERS;
};

const ipAddressing = {
  destinationRequired: true,
  encode: (address) => new SockAddr(address),
  decode: (address) => {
    return {
      ip: address.ip,
      port: address.port,
      domain: address.domain,
    };
  },
};

const bytesToSend = (chunk) => {
  if (chunk instanceof PacketBuilder) {
    return chunk.build().buffer;
  }

  if (chunk instanceof Packet) {
    return chunk.buffer;
  }

  if (Buffer.isBuffer(chunk) || ArrayBuffer.isView(chunk)) {
    return chunk;
  }

  if (chunk && (Buffer.isBuffer(chunk.data) || ArrayBuffer.isView(chunk.data))) {
    return chunk.data;
  }

  throw new Error('Invalid argument - expected Packet | packet description | Buffer | TypedArray | { data, to }');
};

class SocketStream extends Duplex {
  constructor({ domain, type, protocol = 0, bufferSize, bind, connect, to, addressing = ipAddressing, delivers = null, kind = null, ...streamOptions } = {}) {
    super({ ...streamOptions, objectMode: true });

    this.family = domain;
    this.type = type;
    this.protocol = protocol;
    this.kind = kind ?? `family ${domain}, type ${type}, protocol ${protocol}`;
    this.addressing = addressing;
    this.iface = delivers ?? { linktype: linktypeDeliveredBy({ domain, type }) };
    this.defaultDestination = this.toSockAddr(to);
    this.receiving = false;
    this.settleQueuedWrites = null;
    this.connected = false;
    this.established = Promise.resolve(this);

    const socketOptions = { domain, type, protocol };

    if (bufferSize !== undefined) {
      socketOptions.bufferSize = bufferSize;
    }

    this.socket = new Socket(socketOptions);

    this.socket.on('data', (buffer, sender) => {
      this.deliver(buffer, sender);
    });

    this.socket.on('drain', () => {
      this.settleWrites(null);
    });

    this.socket.on('error', (message) => {
      this.failWith(new Error(String(message)));
    });

    if (bind) {
      this.bind(bind);
    }

    if (connect) {
      this.connect(connect);
    }
  }

  toSockAddr(address) {
    if (address === undefined || address === null) {
      return undefined;
    }

    if (address instanceof SockAddr) {
      return address;
    }

    return this.addressing.encode(address);
  }

  peerOf(sender) {
    if (!sender) {
      return null;
    }

    return this.addressing.decode(sender);
  }

  bind(address) {
    this.socket.bind(this.toSockAddr(address));
    return this;
  }

  connect(address) {
    const establishedAtOnce = this.socket.connect(this.toSockAddr(address));
    this.connected = true;

    if (establishedAtOnce === false) {
      this.established = this.connectionSettled();
      this.established.catch(() => {});
    }

    return this;
  }

  connectionSettled() {
    return new Promise((resolve, reject) => {
      const forget = () => {
        this.socket.off('connect', onConnected);
        this.off('error', onFailed);
        this.off('close', onClosed);
      };

      const onConnected = () => {
        forget();
        resolve(this);
      };

      const onFailed = (err) => {
        forget();
        reject(err);
      };

      const onClosed = () => {
        forget();
        reject(new Error('The socket was closed before it connected'));
      };

      this.socket.once('connect', onConnected);
      this.once('error', onFailed);
      this.once('close', onClosed);
    });
  }

  deliver(buffer, sender) {
    const packet = new Packet({
      buffer,
      iface: this.iface,
      timestamp: TimeStamp.now('ns'),
      peer: this.peerOf(sender),
    });

    const consumerKeepsUp = this.push(packet);

    if (!consumerKeepsUp) {
      this.socket.pause();
      this.receiving = false;
    }
  }

  settleWrites(err) {
    const settle = this.settleQueuedWrites;

    if (settle === null) {
      return;
    }

    this.settleQueuedWrites = null;
    settle(err);
  }

  failWith(err) {
    if (this.settleQueuedWrites !== null) {
      this.settleWrites(err);
      return;
    }

    this.destroy(err);
  }

  destinationFor(chunk) {
    if (this.connected) {
      return undefined;
    }

    const destination = this.toSockAddr(chunk.to ?? chunk.peer) ?? this.defaultDestination;

    if (destination === undefined && this.addressing.destinationRequired) {
      throw new Error('No destination: connect the socket, pass "to" to the stream, or write { data, to }');
    }

    return destination;
  }

  bytesOf(chunk) {
    return bytesToSend(chunk);
  }

  _read() {
    if (!this.receiving) {
      this.receiving = true;
      this.socket.resume();
    }
  }

  _write(chunk, encoding, callback) {
    this._writev([{ chunk }], callback);
  }

  _writev(chunks, callback) {
    let batch;

    try {
      batch = chunks.map(({ chunk }) => [this.bytesOf(chunk), this.destinationFor(chunk)]);
    }
    catch (err) {
      callback(err);
      return;
    }

    this.settleQueuedWrites = callback;

    try {
      const everythingWasSent = this.socket.write(batch);

      if (everythingWasSent === true) {
        this.settleWrites(null);
      }
    }
    catch (err) {
      this.settleWrites(err);
    }
  }

  _destroy(err, callback) {
    this.socket.close();
    callback(err);
  }

  get state() {
    if (this.destroyed) {
      return 'closed';
    }

    if (this.connected) {
      return 'connected';
    }

    return 'open';
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<SocketStream ${this.kind} | ${this.state}>`;
  }
}

installExpect(SocketStream);

export { SocketStream, PAYLOAD_WITHOUT_HEADERS, bytesToSend };
export default { SocketStream, PAYLOAD_WITHOUT_HEADERS, bytesToSend };
