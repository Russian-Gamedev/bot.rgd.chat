import { describe, expect, it, mock, spyOn } from 'bun:test';
import { EntityManager } from '@mikro-orm/postgresql';
import { ActivityType, type Client } from 'discord.js';
import type Redis from 'ioredis';
import { MotdEntity } from './entities/motd.entity';
import { MotdService } from './motd.service';
import initRuntimeMotds from './runtime-motds';

const QUEUE_KEY = 'motd:queue';
const LIST_CACHE_KEY = 'motd:list:v1';
const AUTHOR_ID = 42n;
const OTHER_AUTHOR_ID = 99n;

const RUNTIME_ENTRIES = initRuntimeMotds({
  redis: undefined as never,
  client: undefined as never,
  guildSettingsService: undefined as never,
}).map((_, index) => `runtime:${index}`);

// Fisher-Yates swaps every element with itself, so the order stays as built.
function keepQueueOrder() {
  return spyOn(Math, 'random').mockReturnValue(0.999);
}

interface RedisMock extends Redis {
  queue: string[];
}

function createRedisMock(initialQueue: string[] = []): RedisMock {
  const lists = new Map<string, string[]>();
  if (initialQueue.length > 0) lists.set(QUEUE_KEY, [...initialQueue]);
  const strings = new Map<string, string>();

  const redis = {
    get queue() {
      return lists.get(QUEUE_KEY) ?? [];
    },
    del: mock(async (...keys: string[]) => {
      let deleted = 0;
      for (const key of keys) {
        if (lists.delete(key) || strings.delete(key)) deleted++;
      }
      return deleted;
    }),
    rpush: mock(async (key: string, ...values: string[]) => {
      const list = lists.get(key) ?? [];
      list.push(...values);
      lists.set(key, list);
      return list.length;
    }),
    lpush: mock(async (key: string, ...values: string[]) => {
      const list = lists.get(key) ?? [];
      list.unshift(...values);
      lists.set(key, list);
      return list.length;
    }),
    lpop: mock(async (key: string) => lists.get(key)?.shift() ?? null),
    lrem: mock(async (key: string, count: number, value: string) => {
      const list = lists.get(key) ?? [];
      const limit = count === 0 ? Infinity : Math.abs(count);
      const find = () =>
        count < 0 ? list.lastIndexOf(value) : list.indexOf(value);

      let removed = 0;
      let at = find();
      while (at !== -1 && removed < limit) {
        list.splice(at, 1);
        removed++;
        at = find();
      }
      return removed;
    }),
    get: mock(async (key: string) => strings.get(key) ?? null),
    set: mock(async (key: string, value: string) => {
      strings.set(key, value);
      return 'OK';
    }),
  };
  return redis as unknown as RedisMock;
}

function createEmMock() {
  const em = Object.assign(Object.create(EntityManager.prototype), {
    fork: () => em,
    name: 'default',
    persist: mock((_entity: MotdEntity) => ({ flush: async () => undefined })),
    remove: mock((_entity: MotdEntity) => ({ flush: async () => undefined })),
  });
  return em;
}

function createMotd(
  id: number,
  content: string,
  authorId?: bigint,
): MotdEntity {
  const motd = new MotdEntity();
  motd.id = id;
  motd.content = content;
  motd.author_id = authorId;
  return motd;
}

function createService(
  options: { queue?: string[]; rows?: MotdEntity[] } = {},
) {
  const rows = options.rows ?? [];
  const redis = createRedisMock(options.queue);
  const motdRepository = {
    findAll: mock(async () => rows),
    findOne: mock(
      async (where: { id: number; author_id: bigint }) =>
        rows.find(
          (row) => row.id === where.id && row.author_id === where.author_id,
        ) ?? null,
    ),
  };
  const client = {
    isReady: () => true,
    user: { setActivity: mock(() => undefined) },
  };
  const service = new MotdService(
    motdRepository as never,
    createEmMock(),
    client as unknown as Client,
    redis,
    undefined as never,
  );

  return { service, redis, motdRepository, client };
}

describe('MotdService', () => {
  it('rebuilds the queue on startup and shows its head', async () => {
    const random = keepQueueOrder();
    const { service, redis, client } = createService({
      queue: ['db:stale'],
      rows: [createMotd(1, 'first'), createMotd(2, 'second')],
    });

    await service.onBotReady();

    expect(redis.del).toHaveBeenCalledWith(QUEUE_KEY);
    expect(redis.queue).toEqual(['db:second', ...RUNTIME_ENTRIES]);
    expect(client.user.setActivity).toHaveBeenCalledWith('first', {
      type: ActivityType.Playing,
    });
    expect(service.getCurrentMotd()).toBe('first');
    random.mockRestore();
  });

  it('takes the head of the queue on every tick', async () => {
    const { service, redis, motdRepository } = createService({
      queue: ['db:first', 'db:second'],
    });

    await expect(service.getMotd()).resolves.toBe('first');
    await expect(service.getMotd()).resolves.toBe('second');

    expect(redis.queue).toEqual([]);
    expect(motdRepository.findAll).not.toHaveBeenCalled();
  });

  it('pushes a new record to the front without rebuilding', async () => {
    const { service, redis, motdRepository } = createService({
      queue: ['db:old'],
    });

    await service.addMotd('new', AUTHOR_ID);
    await service.addMotd('newest', AUTHOR_ID);

    expect(redis.queue).toEqual(['db:newest', 'db:new', 'db:old']);
    expect(motdRepository.findAll).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalledWith(QUEUE_KEY);
    expect(redis.del).toHaveBeenCalledWith(LIST_CACHE_KEY);
    await expect(service.getMotd()).resolves.toBe('newest');
  });

  it('rebuilds the queue from the database once it runs empty', async () => {
    const random = keepQueueOrder();
    const { service, redis, motdRepository } = createService({
      rows: [createMotd(1, 'first')],
    });

    await expect(service.getMotd()).resolves.toBe('first');

    expect(motdRepository.findAll).toHaveBeenCalledTimes(1);
    expect(redis.del).toHaveBeenCalledWith(QUEUE_KEY);
    expect(redis.queue).toEqual(RUNTIME_ENTRIES);
    random.mockRestore();
  });

  it('removes one own queue slot together with the row', async () => {
    const { service, redis } = createService({
      queue: ['db:same', 'db:gone', 'db:same', 'db:other'],
      rows: [
        createMotd(7, 'gone', AUTHOR_ID),
        createMotd(8, 'same', OTHER_AUTHOR_ID),
      ],
    });

    await expect(service.removeMotd(7, AUTHOR_ID)).resolves.toBe(true);

    expect(redis.lrem).toHaveBeenCalledWith(QUEUE_KEY, 1, 'db:gone');
    expect(redis.queue).toEqual(['db:same', 'db:same', 'db:other']);
    expect(redis.del).toHaveBeenCalledWith(LIST_CACHE_KEY);
  });

  it('keeps the queue when the record is missing or foreign', async () => {
    const { service, redis } = createService({
      queue: ['db:gone'],
      rows: [createMotd(7, 'gone', AUTHOR_ID)],
    });

    await expect(service.removeMotd(7, OTHER_AUTHOR_ID)).resolves.toBe(false);
    await expect(service.removeMotd(8, AUTHOR_ID)).resolves.toBe(false);

    expect(redis.queue).toEqual(['db:gone']);
    expect(redis.lrem).not.toHaveBeenCalled();
  });
});
