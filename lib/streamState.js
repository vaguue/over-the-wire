/**
 * What a protocol that spans several TCP segments has to remember between them.
 * It belongs to the session of the protocol, http.session() for one, which gives it to every packet in order.
 * @class
 * @property {Map} flows - One entry per direction of a connection: the protocol found there, the next sequence number and the protocol's own context.
 */
class StreamState {
  constructor() {
    this.flows = new Map();
  }

  find(key) {
    return this.flows.get(key) ?? null;
  }

  open(key, protocol, nextSequence) {
    const flow = { key, protocol, nextSequence, context: null };

    this.flows.set(key, flow);

    return flow;
  }

  forget(key) {
    this.flows.get(key)?.context?.close();
    this.flows.delete(key);
  }

  clear() {
    for (const key of [...this.flows.keys()]) {
      this.forget(key);
    }
  }

  get size() {
    return this.flows.size;
  }
}

export { StreamState };
export default { StreamState };
