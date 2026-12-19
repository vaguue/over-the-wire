import { EventEmitter } from 'node:events';

const RUNNING = 'running';
const ENDED = 'ended';
const DESTROYED = 'destroyed';

const running = new Set();
let destroyedAtExit = false;

const destroyAll = () => {
  const destroyed = [...running];

  for (const script of destroyed) {
    script.destroy();
  }

  return destroyed.length;
};

const destroyAllAtExit = () => {
  if (destroyedAtExit) {
    return;
  }

  destroyedAtExit = true;
  process.once('exit', destroyAll);
};

class Script extends EventEmitter {
  constructor(name) {
    super();
    this.name = name;
    this.state = RUNNING;
    this.cleanups = [];
    this.awaited = null;

    running.add(this);
    destroyAllAtExit();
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
    running.delete(this);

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

const SYSTEM_NAMES = {
  darwin: ['mac', 'macos', 'darwin'],
  linux: ['linux'],
  win32: ['windows', 'win32'],
};

const runsOn = (supportedSystems, platform) => {
  if (!Array.isArray(supportedSystems)) {
    return true;
  }

  const namesOfThisSystem = SYSTEM_NAMES[platform] ?? [platform];

  return supportedSystems.some(name => namesOfThisSystem.includes(String(name).toLowerCase()));
};

const unsupportedReason = (start, wire) => {
  const { protocols, supported_os: supportedSystems } = start.options ?? {};
  const spoken = wire?.speaks ?? [];
  const platform = wire?.system?.platform ?? process.platform;

  if (Array.isArray(protocols) && !protocols.some(protocol => spoken.includes(protocol))) {
    return `${start.name} works over ${protocols.join(', ')}, this wire speaks ${spoken.length > 0 ? spoken.join(', ') : 'none of them'}`;
  }

  if (!runsOn(supportedSystems, platform)) {
    return `${start.name} supports ${supportedSystems.join(', ')}, this system is ${platform}`;
  }

  return null;
};

const isAvailable = (start, wire) => {
  return unsupportedReason(start, wire) === null;
};

const script = (name, options, body) => {
  const start = (wire, startOptions = {}) => {
    const started = new Script(name);

    Promise.resolve()
      .then(() => {
        const reason = unsupportedReason(start, wire);

        if (reason !== null) {
          const err = new Error(reason);
          err.code = 'ENOTSUPPORTED';
          throw err;
        }

        return body(started, wire, startOptions);
      })
      .catch((err) => {
        started.destroy(err);
      });

    return started;
  };

  Object.defineProperty(start, 'name', { value: name });
  start.startsAScript = true;
  start.options = options;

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

export { Script, script, running, destroyAll, unsupportedReason, isAvailable, runsOn, requiredOption, elapsedMsSince };
