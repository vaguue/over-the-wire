import { FilterBuilder } from '#lib/filter';

const DEFAULT_TIMEOUT_MS = 1000;
const MAX_UNEXAMINED_PACKETS = 4096;

const toPredicate = (filter) => {
  if (filter === undefined || filter === null) {
    return () => true;
  }

  if (typeof filter == 'function') {
    return filter;
  }

  const described = FilterBuilder.from(filter);

  return (packet) => {
    return described.matches(packet);
  };
};

const installExpect = (Stream) => {
  Stream.prototype.watch = function() {
    if (this.unexamined !== undefined) {
      return this;
    }

    this.unexamined = [];
    this.expectations = [];

    this.on('data', (packet) => {
      const expectation = this.expectations.find(candidate => candidate.matches(packet));

      if (expectation !== undefined) {
        this.unexamined.length = 0;
        this.settleExpectation(expectation, packet);
        return;
      }

      this.unexamined.push(packet);

      if (this.unexamined.length > MAX_UNEXAMINED_PACKETS) {
        this.unexamined.shift();
      }
    });

    return this;
  };

  Stream.prototype.settleExpectation = function(expectation, packet) {
    const position = this.expectations.indexOf(expectation);

    if (position >= 0) {
      this.expectations.splice(position, 1);
    }

    clearTimeout(expectation.timer);
    expectation.resolve(packet);
  };

  Stream.prototype.expect = function(filter, { timeout = DEFAULT_TIMEOUT_MS } = {}) {
    this.watch();

    return new Promise((resolve) => {
      const expectation = {
        matches: toPredicate(filter),
        resolve,
        timer: null,
      };

      const alreadyReceived = this.unexamined.findIndex(packet => expectation.matches(packet));

      if (alreadyReceived >= 0) {
        const [packet] = this.unexamined.splice(0, alreadyReceived + 1).slice(-1);
        resolve(packet);
        return;
      }

      expectation.timer = setTimeout(() => {
        this.settleExpectation(expectation, null);
      }, timeout);

      this.expectations.push(expectation);
    });
  };

  return Stream;
};

export { installExpect };
export default { installExpect };
