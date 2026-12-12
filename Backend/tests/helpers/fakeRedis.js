export function createFakeRedis() {
  const store = new Map();
  let clock = Date.now();
  let failure = null;

  function maybeFail() {
    if (!failure) {
      return;
    }

    if (typeof failure === 'function') {
      throw failure();
    }

    throw failure;
  }

  function now() {
    return clock;
  }

  function getEntry(key) {
    const entry = store.get(key);
    if (!entry) {
      return null;
    }

    if (entry.expiresAt !== null && entry.expiresAt <= now()) {
      store.delete(key);
      return null;
    }

    return entry;
  }

  function getCount(key) {
    const entry = getEntry(key);
    return entry ? Number(entry.value) : 0;
  }

  function pttl(key) {
    const entry = getEntry(key);
    if (!entry) {
      return -2;
    }

    if (entry.expiresAt === null) {
      return -1;
    }

    return Math.max(0, entry.expiresAt - now());
  }

  function increment(key, ttlMs) {
    const entry = getEntry(key);
    const value = (entry ? Number(entry.value) : 0) + 1;
    const expiresAt =
      entry?.expiresAt === null || entry?.expiresAt === undefined
        ? now() + ttlMs
        : entry.expiresAt;

    store.set(key, { value, expiresAt });
    return value;
  }

  const redis = {
    async get(key) {
      maybeFail();
      const entry = getEntry(key);
      return entry ? String(entry.value) : null;
    },

    async del(...keys) {
      maybeFail();
      let removed = 0;
      for (const key of keys) {
        if (store.delete(key)) {
          removed += 1;
        }
      }
      return removed;
    },

    async pttl(key) {
      maybeFail();
      return pttl(key);
    },

    async ttl(key) {
      maybeFail();
      const remaining = pttl(key);
      if (remaining < 0) {
        return remaining;
      }
      return Math.ceil(remaining / 1000);
    },

    async eval(script, numberOfKeys, ...args) {
      maybeFail();

      const keys = args.slice(0, numberOfKeys);
      const argv = args.slice(numberOfKeys);
      if (keys.length !== 2) {
        throw new Error('fakeRedis only supports two-key auth limiter scripts');
      }

      if (script.includes('INCR')) {
        const ttlMs = Number(argv[0]);
        const pairCount = increment(keys[0], ttlMs);
        const ipCount = increment(keys[1], ttlMs);
        return [pairCount, ipCount, pttl(keys[0]), pttl(keys[1])];
      }

      return [getCount(keys[0]), getCount(keys[1]), pttl(keys[0]), pttl(keys[1])];
    },

    advance(ms) {
      clock += ms;
    },

    failWith(error) {
      failure = error;
    },

    failOn(error) {
      failure = error;
    },

    clearFailure() {
      failure = null;
    },
  };

  return redis;
}
