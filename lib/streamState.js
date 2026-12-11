/**
 * What a protocol that spans several TCP segments has to remember between them.
 * The caller creates it, gives it to every packet of a capture in order, and drops it when done.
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
    this.flows.delete(key);
  }

  get size() {
    return this.flows.size;
  }
}

const state = () => {
  return new StreamState();
};

export { StreamState, state };
export default { StreamState, state };
