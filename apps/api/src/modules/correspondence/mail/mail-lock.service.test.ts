import { beforeEach, describe, expect, it, vi } from 'vitest';

const pgMock = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  /** Минимальный EventEmitter внутри `vi.hoisted` (без зависимости от ESM-импортов до инициализации). */
  class MiniEmitter {
    private readonly listeners = new Map<string, Set<Listener>>();
    on(event: string, listener: Listener): this {
      const set = this.listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      this.listeners.set(event, set);
      return this;
    }
    off(event: string, listener: Listener): this {
      this.listeners.get(event)?.delete(listener);
      return this;
    }
    emit(event: string, ...args: unknown[]): boolean {
      const set = this.listeners.get(event);
      if (!set || set.size === 0) {
        if (event === 'error') throw args[0];
        return false;
      }
      for (const listener of [...set]) listener(...args);
      return true;
    }
    listenerCount(event: string): number {
      return this.listeners.get(event)?.size ?? 0;
    }
  }

  /** Фейковый `PoolClient` для проверки error-подписок и `release(true)`. */
  class FakePoolClient extends MiniEmitter {
    readonly query = vi.fn();
    readonly release = vi.fn();
  }

  /** Фейковый `Pool` для проверки подписки `pool.on('error')` и `max: 1`. */
  class FakePool extends MiniEmitter {
    static instances: FakePool[] = [];
    readonly connect = vi.fn<() => Promise<FakePoolClient>>();
    readonly end = vi.fn(async () => undefined);
    constructor(readonly config: Record<string, unknown>) {
      super();
      FakePool.instances.push(this);
    }
  }

  return { FakePool, FakePoolClient };
});

vi.mock('pg', () => ({ Pool: pgMock.FakePool }));

import { MAIL_SYNC_ADVISORY_LOCK, MailSyncLock } from './mail-lock.service.js';

/** Создаёт мок `PinoLogger` для проверки предупреждений при обрыве соединений пула. */
function makeLogger() {
  return {
    setContext: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  };
}

describe('MailSyncLock: защита от обрывов пула и утечек advisory-лока', () => {
  beforeEach(() => {
    pgMock.FakePool.instances = [];
    vi.clearAllMocks();
  });

  it('подписывается на pool.on("error") и не роняет процесс на обрыве idle-соединения', () => {
    const logger = makeLogger();
    new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;

    expect(pool.config).toMatchObject({
      max: 1,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 5_000,
      query_timeout: 10_000,
    });
    expect(pool.listenerCount('error')).toBe(1);

    const idleErr = new Error('terminating connection due to administrator command');
    expect(() => pool.emit('error', idleErr)).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith(
      { err: idleErr },
      expect.stringContaining('idle-соединения'),
    );
  });

  it('штатно захватывает и освобождает лок, снимая error-слушатель и возвращая клиент в пул', async () => {
    const logger = makeLogger();
    const lock = new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;
    const client = new pgMock.FakePoolClient();
    client.query
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [] });
    pool.connect.mockResolvedValueOnce(client);

    expect(await lock.tryAcquire()).toBe(true);
    expect(client.listenerCount('error')).toBe(1);
    expect(client.query).toHaveBeenCalledWith('SELECT pg_try_advisory_lock($1) AS locked', [
      MAIL_SYNC_ADVISORY_LOCK.toString(),
    ]);
    // Повторный захват тем же экземпляром не обращается к `pool.connect()` (защита от deadlock max:1).
    expect(await lock.tryAcquire()).toBe(false);
    expect(pool.connect).toHaveBeenCalledTimes(1);

    await lock.release();
    expect(client.query).toHaveBeenCalledWith('SELECT pg_advisory_unlock($1)', [
      MAIL_SYNC_ADVISORY_LOCK.toString(),
    ]);
    expect(client.listenerCount('error')).toBe(0);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith();
  });

  it('при занятом локе (locked: false) снимает слушатель и возвращает клиент в пул без destroy', async () => {
    const logger = makeLogger();
    const lock = new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;
    const client = new pgMock.FakePoolClient();
    client.query.mockResolvedValueOnce({ rows: [{ locked: false }] });
    pool.connect.mockResolvedValueOnce(client);

    expect(await lock.tryAcquire()).toBe(false);
    expect(client.listenerCount('error')).toBe(0);
    expect(client.release).toHaveBeenCalledWith();
  });

  it('при ошибке query в tryAcquire() и release() уничтожает соединение через client.release(true)', async () => {
    const logger = makeLogger();
    const lock = new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;

    // 1. Ошибка при захвате лока → destroy-возврат в пул.
    const failedAcquireClient = new pgMock.FakePoolClient();
    failedAcquireClient.query.mockRejectedValueOnce(new Error('query timeout'));
    pool.connect.mockResolvedValueOnce(failedAcquireClient);

    await expect(lock.tryAcquire()).rejects.toThrow('query timeout');
    expect(failedAcquireClient.listenerCount('error')).toBe(0);
    expect(failedAcquireClient.release).toHaveBeenCalledWith(true);

    // 2. Ошибка при снятии лока → destroy-возврат (PG сам снимет сессионный лок при разрыве).
    const failedReleaseClient = new pgMock.FakePoolClient();
    failedReleaseClient.query
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockRejectedValueOnce(new Error('connection reset'));
    pool.connect.mockResolvedValueOnce(failedReleaseClient);

    expect(await lock.tryAcquire()).toBe(true);
    await expect(lock.release()).rejects.toThrow('connection reset');
    expect(failedReleaseClient.listenerCount('error')).toBe(0);
    expect(failedReleaseClient.release).toHaveBeenCalledWith(true);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('при асинхронном обрыве удерживаемого клиента снимает ссылку, уничтожает клиент и делает release() безопасным no-op', async () => {
    const logger = makeLogger();
    const lock = new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;
    const client = new pgMock.FakePoolClient();
    client.query.mockResolvedValueOnce({ rows: [{ locked: true }] });
    pool.connect.mockResolvedValueOnce(client);

    expect(await lock.tryAcquire()).toBe(true);
    const dropErr = new Error('socket closed unexpectedly');
    expect(() => client.emit('error', dropErr)).not.toThrow();

    expect(logger.warn).toHaveBeenCalledWith(
      { err: dropErr },
      expect.stringContaining('Обрыв соединения'),
    );
    expect(client.listenerCount('error')).toBe(0);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledWith(true);

    // Последующий release() не делает повторный query/release по мёртвому клиенту.
    await lock.release();
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.release).toHaveBeenCalledTimes(1);

    await lock.onModuleDestroy();
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it('конкурентный tryAcquire() во время pool.connect() сразу возвращает false без повторного connect и сбрасывает флаг при ошибке', async () => {
    const logger = makeLogger();
    const lock = new MailSyncLock(logger as never);
    const pool = pgMock.FakePool.instances[0]!;
    let resolveConnect!: (client: InstanceType<typeof pgMock.FakePoolClient>) => void;
    pool.connect.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConnect = resolve;
        }),
    );

    const pFirst = lock.tryAcquire();
    // Пока первый вызов ждёт `pool.connect()`, второй немедленно получает `false` без обращения к пулу.
    expect(await lock.tryAcquire()).toBe(false);
    expect(pool.connect).toHaveBeenCalledTimes(1);

    const client = new pgMock.FakePoolClient();
    client.query
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [] });
    resolveConnect(client);
    expect(await pFirst).toBe(true);
    await lock.release();

    // При сбое `pool.connect()` флаг `acquiring` сбрасывается в `finally`, и следующая попытка работает.
    pool.connect.mockRejectedValueOnce(new Error('connect ETIMEDOUT'));
    await expect(lock.tryAcquire()).rejects.toThrow('connect ETIMEDOUT');

    const retryClient = new pgMock.FakePoolClient();
    retryClient.query.mockResolvedValueOnce({ rows: [{ locked: true }] });
    pool.connect.mockResolvedValueOnce(retryClient);
    expect(await lock.tryAcquire()).toBe(true);
  });
});
