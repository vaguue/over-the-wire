import { EventEmitter } from 'node:events';

const RUNNING = 'running';
const ENDED = 'ended';
const DESTROYED = 'destroyed';
const EVERY_EVENT = 'event';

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
    this.outcome = null;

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
    this.outcome = { result };
    this.cleanUp();

    setImmediate(() => {
      this.emit('end', result);
      this.emit('close');
    });

    return this;
  }

  destroy(err) {
    if (this.destroyed) {
      return this;
    }

    this.state = DESTROYED;
    this.outcome = { failure: err };
    this.cleanUp();

    setImmediate(() => {
      if (err instanceof Error && (this.awaited === null || this.listenerCount('error') > 0)) {
        this.emit('error', err);
      }

      this.emit('close', err);
    });

    return this;
  }

  emit(event, ...values) {
    const heard = super.emit(event, ...values);

    if (event !== EVERY_EVENT) {
      super.emit(EVERY_EVENT, event, ...values);
    }

    return heard;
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
    if (this.awaited !== null) {
      return this.awaited;
    }

    if (this.outcome !== null) {
      this.awaited = this.outcome.failure instanceof Error ? Promise.reject(this.outcome.failure) : Promise.resolve(this.outcome.result);
      return this.awaited;
    }

    this.awaited = new Promise((resolve, reject) => {
      this.once('close', () => {
        if (this.outcome.failure instanceof Error) {
          reject(this.outcome.failure);
          return;
        }

        resolve(this.outcome.result);
      });
    });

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

const unsupportedReason = (name, options, wire) => {
  const { protocols, supported_os: supportedSystems } = options ?? {};
  const spoken = wire?.speaks ?? [];
  const platform = wire?.system?.platform ?? process.platform;

  if (Array.isArray(protocols) && !protocols.some(protocol => spoken.includes(protocol))) {
    return `${name} works over ${protocols.join(', ')}, this wire speaks ${spoken.length > 0 ? spoken.join(', ') : 'none of them'}`;
  }

  if (!runsOn(supportedSystems, platform)) {
    return `${name} supports ${supportedSystems.join(', ')}, this system is ${platform}`;
  }

  return null;
};

const isAvailable = (options, wire) => {
  return unsupportedReason('It', options, wire) === null;
};

const requiredOption = (scriptName, args, name) => {
  if (args[name] === undefined || args[name] === null) {
    const err = new Error(`${scriptName} needs ${name}: ${scriptName}(wire, { ${name} }), or otw ${scriptName} --${name} ...`);
    err.code = 'EINVAL';
    throw err;
  }

  return args[name];
};

const elapsedMsSince = (startedAt) => {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
};

export { Script, running, destroyAll, runsOn, unsupportedReason, isAvailable, requiredOption, elapsedMsSince };
