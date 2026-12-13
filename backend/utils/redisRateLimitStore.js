'use strict';

const Redis = require('ioredis');

let sharedClient = null;

function getSharedClient() {
  if (!sharedClient) {
    sharedClient = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 200, 2000),
    });
    sharedClient.on('error', () => {});
  }
  return sharedClient;
}

async function ensureConnected(client) {
  if (client.status === 'wait' || client.status === 'end') {
    await client.connect();
  }
}

class RedisRateLimitStore {
  constructor(prefix) {
    this.prefix = prefix;
    this.windowMs = 15 * 60 * 1000;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const client = getSharedClient();
    await ensureConnected(client);
    const redisKey = `${this.prefix}:${key}`;
    const now = Date.now();

    const results = await client.multi()
      .incr(redisKey)
      .pttl(redisKey)
      .exec();
    const totalHits = Number(results[0]?.[1] || 0);
    const ttl = Number(results[1]?.[1] || -1);
    if (ttl < 0) {
      await client.pexpire(redisKey, this.windowMs);
    }

    return {
      totalHits,
      resetTime: new Date(now + (ttl > 0 ? ttl : this.windowMs)),
    };
  }

  async decrement(key) {
    const client = getSharedClient();
    await ensureConnected(client);
    await client.decr(`${this.prefix}:${key}`);
  }

  async resetKey(key) {
    const client = getSharedClient();
    await ensureConnected(client);
    await client.del(`${this.prefix}:${key}`);
  }

  async resetAll() {
    const client = getSharedClient();
    await ensureConnected(client);
    let cursor = '0';
    do {
      const [nextCursor, keys] = await client.scan(cursor, 'MATCH', `${this.prefix}:*`, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length) await client.del(...keys);
    } while (cursor !== '0');
  }
}

function createRedisRateLimitStore(prefix) {
  if (process.env.NODE_ENV !== 'production') return undefined;
  return new RedisRateLimitStore(prefix);
}

module.exports = { RedisRateLimitStore, createRedisRateLimitStore };
