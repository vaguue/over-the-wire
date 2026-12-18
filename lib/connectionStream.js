import net from 'node:net';
import { Duplex, Readable } from 'node:stream';

import { Packet } from '#lib/packet';
import { TimeStamp } from '#lib/timestamp';
import { installExpect } from '#lib/expect';
import { PAYLOAD_WITHOUT_HEADERS, bytesToSend } from '#lib/socketStream';

const IP_VERSIONS = {
  inet: 4,
  inet6: 6,
};

const ANY_ADDRESS = {
  inet: '0.0.0.0',
  inet6: '::',
};

class ConnectionStream extends Duplex {
  constructor({ connection, ...streamOptions }) {
    super({ ...streamOptions, objectMode: true, allowHalfOpen: false });

    this.connection = connection;
    this.iface = { linktype: PAYLOAD_WITHOUT_HEADERS };
    this.local = { ip: connection.localAddress, port: connection.localPort };
    this.peer = { ip: connection.remoteAddress, port: connection.remotePort };
    this.unsupported = [];
    this.receiving = false;
    this.peerFinished = false;

    connection.pause();

    connection.on('data', (bytes) => {
      this.deliver(bytes);
    });

    connection.on('end', () => {
      this.peerFinished = true;
      this.push(null);
    });

    connection.on('error', (err) => {
      this.destroy(err);
    });

    connection.on('close', () => {
      if (!this.peerFinished) {
        this.destroy();
      }
    });
  }

  deliver(buffer) {
    const packet = new Packet({
      buffer,
      iface: this.iface,
      timestamp: TimeStamp.now('ns'),
      peer: this.peer,
    });

    const consumerKeepsUp = this.push(packet);

    if (!consumerKeepsUp) {
      this.connection.pause();
      this.receiving = false;
    }
  }

  _read() {
    if (!this.receiving) {
      this.receiving = true;
      this.connection.resume();
    }
  }

  _write(chunk, encoding, callback) {
    let bytes;

    try {
      bytes = bytesToSend(chunk);
    }
    catch (err) {
      callback(err);
      return;
    }

    this.connection.write(bytes, callback);
  }

  _final(callback) {
    if (this.connection.destroyed || this.connection.writableEnded) {
      callback();
      return;
    }

    this.connection.end(callback);
  }

  _destroy(err, callback) {
    this.connection.destroy();
    callback(err);
  }
}

installExpect(ConnectionStream);

class ConnectionListener extends Readable {
  constructor({ server, onAccepted = () => {}, ...streamOptions }) {
    super({ ...streamOptions, objectMode: true });

    const { address, port } = server.address();

    this.server = server;
    this.local = { ip: address, port };
    this.unsupported = [];

    server.on('connection', (connection) => {
      const stream = new ConnectionStream({ connection });

      onAccepted(stream);
      this.push(stream);
    });

    server.on('error', (err) => {
      this.destroy(err);
    });
  }

  _read() {
  }

  _destroy(err, callback) {
    this.server.close();
    callback(err);
  }
}

const openConnection = ({ family, bind, connect, keepAlive }) => {
  return new Promise((resolve, reject) => {
    const connection = net.connect({
      host: connect.ip,
      port: connect.port,
      family: IP_VERSIONS[family],
      localAddress: bind?.ip,
      localPort: bind?.port,
      keepAlive,
    });

    connection.once('error', reject);

    connection.once('connect', () => {
      connection.off('error', reject);
      resolve(new ConnectionStream({ connection }));
    });
  });
};

const openListener = ({ family, bind, backlog, keepAlive, ipv6Only, onAccepted }) => {
  return new Promise((resolve, reject) => {
    const server = net.createServer({ keepAlive });

    server.once('error', reject);

    server.listen({ host: bind?.ip ?? ANY_ADDRESS[family], port: bind?.port ?? 0, backlog, ipv6Only }, () => {
      server.off('error', reject);
      resolve(new ConnectionListener({ server, onAccepted }));
    });
  });
};

export { ConnectionStream, ConnectionListener, openConnection, openListener };
export default { ConnectionStream, ConnectionListener, openConnection, openListener };
