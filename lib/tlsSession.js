import nodeTls from 'node:tls';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { EventEmitter } from 'node:events';

import { StreamState } from '#lib/streamState';

const SESSION_CLOSED = 'ERR_TLS_SESSION_CLOSED';
const NOT_AN_ADDRESS = 0;
const NOTHING = Buffer.alloc(0);

const stoppedWith = (code) => {
  return Object.assign(new Error(`The TLS session has stopped: ${code}`), { code });
};

class RecordTransport extends Duplex {
  constructor({ onRecords }) {
    super({ allowHalfOpen: false });
    this.onRecords = onRecords;
  }

  _read() {}

  _write(records, encoding, done) {
    this.onRecords(records);
    done();
  }
}

/**
 * One side of a TLS conversation and everything that has to be remembered while it lasts: the keys,
 * the place in the handshake, the records that are still incomplete. OpenSSL of Node.js does the cryptography.
 * The session sends nothing: that is the work of the transport, a socket or a capture device.
 * receive takes the bytes that came from the peer and returns the plaintext in them, protect takes plaintext
 * and returns the records to write, end returns the close_notify to write.
 * What TLS itself owes the peer, the flights of the handshake and the answers to alerts, is not the result
 * of a call and comes in the 'records' event, for the transport to write as well.
 * A session made without options only reads: give it the packets of a capture with read.
 * @class
 * @property {boolean} isServer - Whether this side answers the handshake instead of starting it.
 * @property {boolean} secure - Whether the handshake is over.
 * @property {boolean} ended - Whether the peer said close_notify.
 * @property {boolean} closed - Whether close was called.
 * @property {string} error - The code of the error that stopped the session, ERR_* or the code of OpenSSL.
 * @property {StreamState} state - The streams found in the packets given to read.
 * @property {tls.TLSSocket} connection - The connection of node:tls behind the session, once it was opened.
 * @fires TlsSession#records
 * @fires TlsSession#secure
 * @fires TlsSession#end
 * @fires TlsSession#error
 */
class TlsSession extends EventEmitter {
  constructor(options = {}) {
    super();

    const { isServer = false, serverName = null, alpn = null, ...passedToNode } = options;

    this.isServer = isServer;
    this.serverName = serverName;
    this.alpn = alpn;
    this.passedToNode = passedToNode;
    this.state = new StreamState();
    this.transport = null;
    this.connection = null;
    this.secure = false;
    this.ended = false;
    this.closed = false;
    this.error = null;
    this.waitingForHandshake = [];
    this.callsOwedRecords = [];
    this.plaintextOfTheCall = null;
    this.plaintextBetweenCalls = [];
  }

  read(packet) {
    return packet.with(this.state).layers.TLS?.records ?? [];
  }

  nodeOptions() {
    const options = { ...this.passedToNode };

    if (this.alpn !== null) {
      options.ALPNProtocols = this.alpn;
    }

    if (this.isServer) {
      return { ...options, isServer: true, secureContext: nodeTls.createSecureContext(this.passedToNode) };
    }

    if (this.serverName !== null) {
      options.host = this.serverName;
    }

    if (this.serverName !== null && net.isIP(this.serverName) === NOT_AN_ADDRESS) {
      options.servername = this.serverName;
    }

    return options;
  }

  open() {
    if (this.connection !== null) {
      return this.connection;
    }

    this.transport = new RecordTransport({
      onRecords: (records) => {
        this.keepRecords(records);
      },
    });

    const options = this.nodeOptions();

    this.connection = this.isServer
      ? new nodeTls.TLSSocket(this.transport, options)
      : nodeTls.connect({ ...options, socket: this.transport });

    this.connection.once(this.isServer ? 'secure' : 'secureConnect', () => {
      this.secure = true;

      const details = this.details();

      for (const { resolve } of this.waitingForHandshake.splice(0)) {
        resolve(details);
      }

      this.emit('secure', details);
    });

    this.connection.on('data', (plaintext) => {
      this.keepPlaintext(plaintext);
    });

    this.connection.on('end', () => {
      this.ended = true;
      this.emit('end');
    });

    this.connection.on('error', (err) => {
      this.fail(err);
    });

    return this.connection;
  }

  keepRecords(records) {
    const [call] = this.callsOwedRecords;

    if (call === undefined || !this.secure) {
      this.emit('records', records);
      return;
    }

    call.records.push(records);
  }

  keepPlaintext(plaintext) {
    const kept = this.plaintextOfTheCall ?? this.plaintextBetweenCalls;

    kept.push(plaintext);
  }

  recordsOf(start) {
    return new Promise((resolve) => {
      const call = { records: [] };

      this.callsOwedRecords.push(call);

      start(() => {
        this.callsOwedRecords.splice(this.callsOwedRecords.indexOf(call), 1);
        resolve(Buffer.concat(call.records));
      });
    });
  }

  details() {
    return {
      version: this.connection.getProtocol(),
      cipher: this.connection.getCipher()?.name ?? null,
      alpn: this.connection.alpnProtocol || null,
      serverName: this.connection.servername || null,
      authorized: this.connection.authorized,
      authorizationError: this.connection.authorizationError ?? null,
      peerCertificate: this.connection.getPeerX509Certificate() ?? null,
    };
  }

  fail(err) {
    this.error = this.error ?? err.code ?? err.message;

    for (const { reject } of this.waitingForHandshake.splice(0)) {
      reject(err);
    }

    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
  }

  get stopped() {
    return this.closed || this.error !== null;
  }

  handshake() {
    if (this.stopped) {
      return Promise.reject(stoppedWith(this.error ?? SESSION_CLOSED));
    }

    if (this.secure) {
      return Promise.resolve(this.details());
    }

    return new Promise((resolve, reject) => {
      this.waitingForHandshake.push({ resolve, reject });
      this.open();
    });
  }

  receive(records) {
    if (this.stopped) {
      return NOTHING;
    }

    this.open();

    const outer = this.plaintextOfTheCall;
    const plaintext = this.plaintextBetweenCalls.splice(0);

    this.plaintextOfTheCall = plaintext;

    try {
      this.transport.push(records);
    }
    finally {
      this.plaintextOfTheCall = outer;
    }

    return Buffer.concat(plaintext);
  }

  protect(plaintext) {
    if (this.stopped) {
      return Promise.resolve(NOTHING);
    }

    return this.recordsOf((written) => {
      this.open().write(plaintext, written);
    });
  }

  end() {
    if (this.stopped || this.connection === null) {
      return Promise.resolve(NOTHING);
    }

    return this.recordsOf((written) => {
      this.connection.end(written);
    });
  }

  close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.state.clear();

    for (const { reject } of this.waitingForHandshake.splice(0)) {
      reject(stoppedWith(SESSION_CLOSED));
    }

    if (this.connection !== null) {
      this.connection.destroy();
      this.transport.destroy();
    }
  }
}

const session = (options) => {
  return new TlsSession(options);
};

export { TlsSession, session };
export default { TlsSession, session };
