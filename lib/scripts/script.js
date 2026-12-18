import { EventEmitter } from 'node:events';

const RUNNING = 'running';
const ENDED = 'ended';
const DESTROYED = 'destroyed';

class Script extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.state = RUNNING;
    this.cleanups = [];
    this.awaited = null;
  }

  get destroyed() {
    return this.state !== RUNNING;
  }

  onDestroy(cleanup) {
    if (this.destroyed) {
      cleanup();
      return this;
    }

    this.cleanups.push(cleanup);
    return this;
  }

  cleanUp() {
    const cleanups = this.cleanups;
    this.cleanups = [];

    for (const cleanup of cleanups) {
      cleanup();
    }
  }

  end(result) {
    if (this.destroyed) {
      return this;
    }

    this.state = ENDED;
    this.cleanUp();
    this.emit('end', result);
    this.emit('close');
    return this;
  }

  destroy(err) {
    if (this.destroyed) {
      return this;
    }

    this.state = DESTROYED;
    this.cleanUp();

    if (err instanceof Error && (this.awaited === null || this.listenerCount('error') > 0)) {
      this.emit('error', err);
    }

    this.emit('close', err);
    return this;
  }

  report(event, ...values) {
    if (this.destroyed) {
      return false;
    }

    this.emit(event, ...values);
    return true;
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);

      this.onDestroy(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  result() {
    if (this.awaited === null) {
      this.awaited = new Promise((resolve, reject) => {
        this.once('end', resolve);
        this.once('close', (err) => {
          if (err instanceof Error) {
            reject(err);
            return;
          }

          resolve();
        });
      });
    }

    return this.awaited;
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `<Script ${this.name} | ${this.state}>`;
  }
}

const script = (name, body) => {
  const start = (wire, options = {}) => {
    const running = new Script(name);

    Promise.resolve()
      .then(() => body(running, wire, options))
      .catch((err) => {
        running.destroy(err);
      });

    return running;
  };

  Object.defineProperty(start, 'name', { value: name });

  return start;
};

const requiredOption = (scriptName, options, name) => {
  if (options[name] === undefined || options[name] === null) {
    const err = new Error(`${scriptName} needs { ${name} }`);
    err.code = 'EINVAL';
    throw err;
  }

  return options[name];
};

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export { Script, script, requiredOption, elapsedMsSince };
