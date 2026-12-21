import { describe, expect, it, vi } from 'vitest';

import { OfficeSessionsStore } from './office-sessions.store.js';

/** Реестр офисных сессий (#356): ключи документа под TTL для drop уволенного. */

function make(status = 'ready') {
  const exec = vi.fn(async () => []);
  const pipeline = {
    sadd: vi.fn(() => pipeline),
    expire: vi.fn(() => pipeline),
    exec,
  };
  const redis = {
    status,
    pipeline: vi.fn(() => pipeline),
    smembers: vi.fn(async (key: string) =>
      key.includes('nodus:office:documents:') ? ['user-1'] : ['file-1.v1'],
    ),
    get: vi.fn(async () => null as string | null),
    eval: vi.fn(async () => 'file-1.v1.abcd1234' as unknown),
    del: vi.fn(async () => 1),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const store = new OfficeSessionsStore(redis as never, logger as never);
  return { store, redis, pipeline, logger };
}

/** Мини-Redis с настоящими set-ами и строковыми ключами: проверяем итоговое состояние реестра. */
function makeMemory() {
  const sets = new Map<string, Set<string>>();
  const strings = new Map<string, string>();
  const redis = {
    status: 'ready',
    pipeline: () => {
      const ops: (() => void)[] = [];
      const pipeline = {
        sadd: (key: string, member: string) => {
          ops.push(() => {
            const set = sets.get(key) ?? new Set<string>();
            set.add(member);
            sets.set(key, set);
          });
          return pipeline;
        },
        expire: () => pipeline,
        exec: async () => {
          for (const op of ops) op();
          return [];
        },
      };
      return pipeline;
    },
    smembers: async (key: string) => [...(sets.get(key) ?? [])],
    get: async (key: string) => strings.get(key) ?? null,
    eval: async (script: string, _numKeys: number, key: string, arg1: string) => {
      if (script.includes('pexpire') || script.includes('expire')) {
        const cur = strings.get(key);
        if (cur) return cur;
        strings.set(key, arg1);
        return arg1;
      }
      if (strings.get(key) === arg1) {
        strings.delete(key);
        return 1;
      }
      return 0;
    },
    del: async (key: string) => {
      strings.delete(key);
      return sets.delete(key) ? 1 : 0;
    },
  };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const store = new OfficeSessionsStore(redis as never, logger as never);
  return { store, sets, strings };
}

describe('OfficeSessionsStore (#356)', () => {
  it('register пишет ключ в set пользователя и пользователя в set документа', async () => {
    const { store, pipeline } = make();
    await store.register('user-1', 'file-1.v1');

    expect(pipeline.sadd).toHaveBeenCalledWith('nodus:office:sessions:user-1', 'file-1.v1');
    expect(pipeline.sadd).toHaveBeenCalledWith('nodus:office:documents:file-1.v1', 'user-1');
    expect(pipeline.expire).toHaveBeenCalledWith('nodus:office:sessions:user-1', 604_800);
    expect(pipeline.expire).toHaveBeenCalledWith('nodus:office:documents:file-1.v1', 604_800);
    expect(pipeline.exec).toHaveBeenCalledTimes(1);
  });

  it('keysOf и editorsOf читают обе стороны реестра', async () => {
    const { store, redis } = make();
    await expect(store.keysOf('user-1')).resolves.toEqual(['file-1.v1']);
    expect(redis.smembers).toHaveBeenCalledWith('nodus:office:sessions:user-1');

    await expect(store.editorsOf('file-1.v1')).resolves.toEqual(['user-1']);
    expect(redis.smembers).toHaveBeenCalledWith('nodus:office:documents:file-1.v1');
  });

  it('clear чистит ключи пользователя, но НЕ членство в документе (#356)', async () => {
    const { store } = makeMemory();
    await store.register('user-1', 'file-1.v1');

    await store.clear('user-1');

    // Пользователь больше не в своём set, но документ помнит редактора:
    // вторая линия колбэка должна видеть уволенного даже после сбоя drop.
    await expect(store.keysOf('user-1')).resolves.toEqual([]);
    await expect(store.editorsOf('file-1.v1')).resolves.toEqual(['user-1']);
  });

  it('Redis недоступен: register не валит открытие редактора, пишет warn', async () => {
    const { store, logger } = make('connecting');
    await expect(store.register('user-1', 'file-1.v1')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    // Повторный сбой в пределах окна троттлинга не дублирует предупреждение.
    await expect(store.clearActiveEditKey('file-1', 'file-1.v1.a')).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('register в режиме view не добавляет в documents:<key>, но пишет file-sessions:<fileId>', async () => {
    const { store, pipeline } = make();
    await store.register('user-2', 'file-9.v1', 'view', 'file-9');

    expect(pipeline.sadd).toHaveBeenCalledWith('nodus:office:sessions:user-2', 'file-9.v1');
    expect(pipeline.sadd).not.toHaveBeenCalledWith(
      'nodus:office:documents:file-9.v1',
      expect.anything(),
    );
    expect(pipeline.sadd).toHaveBeenCalledWith(
      'nodus:office:file-sessions:file-9',
      'user-2|file-9.v1',
    );
    expect(pipeline.expire).toHaveBeenCalledWith('nodus:office:file-sessions:file-9', 604_800);
  });

  it('sessionsOfFile разбирает пары userId|documentKey, отсекает битые записи и чистится через clearFileSessions', async () => {
    const { store, redis } = make();
    redis.smembers.mockResolvedValueOnce([
      'user-1|file-1.v1',
      'broken-no-sep',
      '|empty-user',
      'user-2|file-1.v2|extra',
    ]);

    await expect(store.sessionsOfFile('file-1')).resolves.toEqual([
      { userId: 'user-1', documentKey: 'file-1.v1' },
      { userId: 'user-2', documentKey: 'file-1.v2|extra' },
    ]);
    expect(redis.smembers).toHaveBeenCalledWith('nodus:office:file-sessions:file-1');

    await store.clearFileSessions('file-1');
    expect(redis.del).toHaveBeenCalledWith('nodus:office:file-sessions:file-1');
  });

  it('getActiveEditKey, getOrCreateActiveEditKey и clearActiveEditKey работают через единый ключ эпохи', async () => {
    const { store } = makeMemory();

    await expect(store.getActiveEditKey('file-1')).resolves.toBeNull();

    const firstKey = await store.getOrCreateActiveEditKey('file-1', 3);
    expect(firstKey).toMatch(/^file-1\.v3\.[0-9a-f]{8}$/);
    await expect(store.getActiveEditKey('file-1')).resolves.toBe(firstKey);

    // Повторный вход в правку возвращает уже существующий активный ключ.
    const secondKey = await store.getOrCreateActiveEditKey('file-1', 4);
    expect(secondKey).toBe(firstKey);

    // Чужой expectedKey не сбрасывает активную сессию; свой — сбрасывает.
    await store.clearActiveEditKey('file-1', 'wrong-key');
    await expect(store.getActiveEditKey('file-1')).resolves.toBe(firstKey);

    await store.clearActiveEditKey('file-1', firstKey);
    await expect(store.getActiveEditKey('file-1')).resolves.toBeNull();
  });

  it('getOrCreateActiveEditKey и getActiveEditKey имеют fallback при недоступном Redis и пустом ответе eval', async () => {
    const { store: downStore, logger } = make('connecting');
    await expect(downStore.getActiveEditKey('file-5')).resolves.toBeNull();
    await expect(downStore.getOrCreateActiveEditKey('file-5', 2)).resolves.toBe('file-5.v2');
    expect(logger.warn).toHaveBeenCalledTimes(1);

    const { store, redis } = make();
    redis.eval.mockResolvedValueOnce('');
    const candidate = await store.getOrCreateActiveEditKey('file-6', 7);
    expect(candidate).toMatch(/^file-6\.v7\.[0-9a-f]{8}$/);

    redis.get.mockResolvedValueOnce('file-6.v7.deadbeef');
    await expect(store.getActiveEditKey('file-6')).resolves.toBe('file-6.v7.deadbeef');
  });
});
