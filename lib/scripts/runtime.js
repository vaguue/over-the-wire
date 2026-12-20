import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { givenArguments } from '#lib/scripts/arguments';

const FAILURE = Symbol('failure');
const RUNNING = 'running';
const ENDED = 'ended';
const STOPPED = 'stopped';
const FAILED = 'failed';
const LISTENER_ADDED = 'newListener';
const DEFAULT_STOP_TIMEOUT_MS = 3000;

const active = new Set();

class Run extends EventEmitter {
  constructor(name, bus, stopping, teardown) {
    super();
    this.name = name;
    this.bus = bus;
    this.stopping = stopping;
    this.teardown = teardown;
    this.state = RUNNING;
    this.dispatching = false;

    this.on(LISTENER_ADDED, (event) => {
      if (this.dispatching || event === LISTENER_ADDED) {
        return;
      }

      this.dispatching = true;

      process.nextTick(() => {
        this.dispatch();
      });
    });
  }

  dispatch() {
    this.bus.on('data', (item) => {
      if (item[FAILURE] !== undefined) {
        this.emit('error', item[FAILURE]);
        return;
      }

      this.emit(item.event, item);
    });

    this.bus.once('close', () => {
      this.emit('end');
    });
  }

  async *[Symbol.asyncIterator]() {
    this.dispatching = true;

    try {
      for await (const item of this.bus) {
        if (item[FAILURE] !== undefined) {
          throw item[FAILURE];
        }

        yield item;
      }
    }
    catch (err) {
      if (this.state !== STOPPED) {
        throw err;
      }
    }
  }

  stop() {
    if (this.state === RUNNING) {
      this.state = STOPPED;
    }

    this.stopping.abort();
    this.bus.destroy();
    return this.teardown();
  }

  stream() {
    return Readable.from(this);
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<Run ${this.name} | ${this.state}>`;
  }
}

const carryOut = async (script, context, bus, wire, prepared) => {
  const args = await prepared;

  if (bus.destroyed) {
    return;
  }

  const returned = script.default.call(context, wire, args);

  if (returned?.[Symbol.asyncIterator] === undefined) {
    await returned;
    return;
  }

  for await (const item of returned) {
    if (bus.destroyed) {
      break;
    }

    context.emit(item.event, item);
  }
};

const run = (script, wire, args = {}) => {
  const bus = new Readable({ objectMode: true, read() {} });
  const stopping = new AbortController();

  const context = {
    signal: stopping.signal,
    emit(event, data) {
      if (!bus.destroyed) {
        bus.push({ event, ...data });
      }
    },
  };

  let given = args;

  const prepared = Promise.resolve().then(() => {
    given = givenArguments(script, args);
    return script.setup?.call(context, wire, given);
  });

  let tornDown = null;

  const teardown = () => {
    if (tornDown === null) {
      tornDown = prepared
        .catch(() => {})
        .then(() => {
          return script.teardown?.call(context, wire, given);
        })
        .finally(() => {
          active.delete(running);
        });
    }

    return tornDown;
  };

  const running = new Run(script.default.name, bus, stopping, teardown);

  const ended = () => {
    if (bus.destroyed) {
      return;
    }

    running.state = ENDED;
    bus.push(null);
  };

  const failed = (err) => {
    if (bus.destroyed) {
      return;
    }

    running.state = FAILED;
    bus.push({ [FAILURE]: err });
    bus.push(null);
  };

  const failedAndTornDown = (err) => {
    teardown().catch(() => {}).then(() => {
      failed(err);
    });
  };

  active.add(running);

  carryOut(script, context, bus, wire, prepared.then(() => given)).then(() => {
    teardown().then(ended, failed);
  }, failedAndTornDown);

  bus.once('close', () => {
    if (!bus.readableEnded) {
      stopping.abort();
      teardown().catch(() => {});
    }
  });

  return running;
};

const stopAll = async ({ timeout = DEFAULT_STOP_TIMEOUT_MS } = {}) => {
  const stopping = [...active];
  let timer = null;

  const gaveUpWaiting = new Promise((resolve) => {
    timer = setTimeout(resolve, timeout);
  });

  await Promise.race([Promise.allSettled(stopping.map(running => running.stop())), gaveUpWaiting]);
  clearTimeout(timer);

  return stopping.length;
};

export { run, Run, active, stopAll };
