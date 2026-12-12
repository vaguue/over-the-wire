const HANDSHAKE_HEADER_LENGTH = 4;
const RANDOM_LENGTH = 32;
const VERSION_LENGTH = 2;
const CIPHER_SUITE_LENGTH = 2;

const HandshakeTypes = {
  HelloRequest: 0,
  ClientHello: 1,
  ServerHello: 2,
  NewSessionTicket: 4,
  EndOfEarlyData: 5,
  EncryptedExtensions: 8,
  Certificate: 11,
  ServerKeyExchange: 12,
  CertificateRequest: 13,
  ServerHelloDone: 14,
  CertificateVerify: 15,
  ClientKeyExchange: 16,
  Finished: 20,
  CertificateStatus: 22,
  KeyUpdate: 24,
};

const ExtensionTypes = {
  ServerName: 0,
  SupportedGroups: 10,
  SignatureAlgorithms: 13,
  Alpn: 16,
  SessionTicket: 35,
  SupportedVersions: 43,
  PskKeyExchangeModes: 45,
  KeyShare: 51,
  RenegotiationInfo: 65281,
};

const HOST_NAME = 0;
const knownHandshakeTypes = new Set(Object.values(HandshakeTypes));

class ByteCursor {
  constructor(bytes) {
    this.bytes = bytes;
    this.position = 0;
  }

  get remaining() {
    return this.bytes.length - this.position;
  }

  take(count) {
    if (count > this.remaining) {
      throw new RangeError('The message ends before its fields do');
    }

    const taken = this.bytes.subarray(this.position, this.position + count);

    this.position += count;

    return taken;
  }

  unsigned(byteCount) {
    return this.take(byteCount).readUIntBE(0, byteCount);
  }

  vector(lengthByteCount) {
    return new ByteCursor(this.take(this.unsigned(lengthByteCount)));
  }

  each(readItem) {
    const items = [];

    while (this.remaining > 0) {
      items.push(readItem(this));
    }

    return items;
  }
}

const extensionsFrom = (cursor) => {
  if (cursor.remaining === 0) {
    return [];
  }

  return cursor.vector(2).each((list) => {
    return { type: list.unsigned(2), data: list.vector(2).bytes };
  });
};

const dataOf = (extensions, type) => {
  return extensions.find(extension => extension.type === type)?.data ?? null;
};

const serverNameFrom = (extensions) => {
  const data = dataOf(extensions, ExtensionTypes.ServerName);

  if (data === null || data.length === 0) {
    return null;
  }

  const names = new ByteCursor(data).vector(2).each((list) => {
    return { type: list.unsigned(1), name: list.vector(2).bytes.toString('latin1') };
  });

  return names.find(({ type }) => type === HOST_NAME)?.name ?? null;
};

const alpnFrom = (extensions) => {
  const data = dataOf(extensions, ExtensionTypes.Alpn);

  if (data === null) {
    return [];
  }

  return new ByteCursor(data).vector(2).each(list => list.vector(1).bytes.toString('latin1'));
};

const offeredVersionsFrom = (extensions) => {
  const data = dataOf(extensions, ExtensionTypes.SupportedVersions);

  if (data === null) {
    return [];
  }

  return new ByteCursor(data).vector(1).each(list => list.unsigned(VERSION_LENGTH));
};

const selectedVersionFrom = (extensions, legacyVersion) => {
  const data = dataOf(extensions, ExtensionTypes.SupportedVersions);

  if (data === null) {
    return legacyVersion;
  }

  return new ByteCursor(data).unsigned(VERSION_LENGTH);
};

const clientHelloFrom = (body) => {
  const cursor = new ByteCursor(body);
  const legacyVersion = cursor.unsigned(VERSION_LENGTH);
  const random = cursor.take(RANDOM_LENGTH);
  const sessionId = cursor.vector(1).bytes;
  const cipherSuites = cursor.vector(2).each(list => list.unsigned(CIPHER_SUITE_LENGTH));
  const compressionMethods = [...cursor.vector(1).bytes];
  const extensions = extensionsFrom(cursor);
  const offeredVersions = offeredVersionsFrom(extensions);

  return {
    version: Math.max(legacyVersion, ...offeredVersions),
    random,
    sessionId,
    cipherSuites,
    compressionMethods,
    extensions,
    serverName: serverNameFrom(extensions),
    alpn: alpnFrom(extensions),
    versions: offeredVersions.length > 0 ? offeredVersions : [legacyVersion],
  };
};

const serverHelloFrom = (body) => {
  const cursor = new ByteCursor(body);
  const legacyVersion = cursor.unsigned(VERSION_LENGTH);
  const random = cursor.take(RANDOM_LENGTH);
  const sessionId = cursor.vector(1).bytes;
  const cipherSuite = cursor.unsigned(CIPHER_SUITE_LENGTH);
  const compressionMethod = cursor.unsigned(1);
  const extensions = extensionsFrom(cursor);

  return {
    version: selectedVersionFrom(extensions, legacyVersion),
    random,
    sessionId,
    cipherSuite,
    compressionMethod,
    extensions,
    alpn: alpnFrom(extensions),
  };
};

const readersByType = {
  [HandshakeTypes.ClientHello]: clientHelloFrom,
  [HandshakeTypes.ServerHello]: serverHelloFrom,
};

const describedBody = (type, body) => {
  const readBody = readersByType[type];

  if (readBody === undefined) {
    return {};
  }

  try {
    return readBody(body);
  }
  catch (err) {
    return {};
  }
};

const handshakeMessagesFrom = (fragment) => {
  const messages = [];
  const cursor = new ByteCursor(fragment);

  while (cursor.remaining > 0) {
    if (cursor.remaining < HANDSHAKE_HEADER_LENGTH) {
      return [];
    }

    const type = cursor.unsigned(1);
    const length = cursor.unsigned(3);

    if (!knownHandshakeTypes.has(type) || length > cursor.remaining) {
      return [];
    }

    const body = cursor.take(length);

    messages.push({ type, length, body, ...describedBody(type, body) });
  }

  return messages;
};

export { HandshakeTypes, ExtensionTypes, ByteCursor, handshakeMessagesFrom };
export default { HandshakeTypes, ExtensionTypes, handshakeMessagesFrom };
