import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Pool, type PoolClient } from 'pg';

/**
 * Выделенное соединение для сессионного advisory-лока цикла приёма (#56;
 * код-ревью: лок/анлок поверх пула Prisma мог уходить в разные соединения —
 * лок «утекал», взаимное исключение не гарантировалось). Сессионный лок
 * привязан к соединению: пул из ОДНОГО pg-соединения гарантирует, что анлок
 * уйдёт туда же. Ключ — константа: второй процесс приёма не заводим.
 */
export const MAIL_SYNC_ADVISORY_LOCK = 9056n;

/** Состояние удерживаемого соединения advisory-лока вместе с его обработчиком ошибок. */
interface HeldLockClient {
  readonly client: PoolClient;
  readonly onError: (error: Error) => void;
  readonly isBroken: () => boolean;
}

@Injectable()
export class MailSyncLock implements OnModuleDestroy {
  private readonly pool: Pool;
  private held: HeldLockClient | null = null;
  /** Синхронный флаг захвата: блокирует параллельный `tryAcquire()` до завершения `pool.connect()` (пул `max: 1`). */
  private acquiring = false;

  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(MailSyncLock.name);
    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 1,
      idleTimeoutMillis: 60_000,
      connectionTimeoutMillis: 5_000,
      query_timeout: 10_000,
    });
    // Обрыв idle-соединения в пуле `pg` без слушателя `error` роняет весь процесс Node.js (ERR_UNHANDLED_ERROR).
    this.pool.on('error', (error: Error) => {
      this.logger.warn({ err: error }, 'Ошибка idle-соединения пула advisory-лока почты');
    });
  }

  /** Захватить лок цикла; false — приём уже ведёт другой процесс (или текущий экземпляр). */
  async tryAcquire(): Promise<boolean> {
    if (this.held !== null || this.acquiring) return false;
    this.acquiring = true;
    try {
      const client = await this.pool.connect();
      let broken = false;
      const onClientError = (error: Error): void => {
        broken = true;
        this.logger.warn({ err: error }, 'Обрыв соединения advisory-лока почты');
        // Если клиент удерживается в `this.held`, сбрасываем ссылку и уничтожаем битое соединение,
        // чтобы пул `max: 1` не остался заблокированным и не потерял слот до перезапуска API.
        if (this.held?.client === client) {
          this.held = null;
          client.off('error', onClientError);
          try {
            client.release(true);
          } catch {
            // Соединение уже освобождено параллельным `release()`.
          }
        }
      };
      client.on('error', onClientError);

      try {
        const result = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1) AS locked',
          [MAIL_SYNC_ADVISORY_LOCK.toString()],
        );
        if (broken) {
          client.off('error', onClientError);
          client.release(true);
          return false;
        }
        if (!result.rows[0]?.locked) {
          client.off('error', onClientError);
          client.release();
          return false;
        }
        // Соединение держим (не в пул) до release — анлок тем же соединением.
        this.held = { client, onError: onClientError, isBroken: () => broken };
        return true;
      } catch (error) {
        client.off('error', onClientError);
        // При сбое/таймауте `query` уничтожаем соединение (`true`), чтобы PG снял сессионный лок.
        client.release(true);
        throw error;
      }
    } finally {
      this.acquiring = false;
    }
  }

  /** Освободить лок и вернуть соединение в пул (либо уничтожить его при ошибке/обрыве). */
  async release(): Promise<void> {
    const held = this.held;
    this.held = null;
    if (!held) return;
    let destroyClient = false;
    try {
      await held.client.query('SELECT pg_advisory_unlock($1)', [
        MAIL_SYNC_ADVISORY_LOCK.toString(),
      ]);
    } catch (error) {
      destroyClient = true;
      this.logger.warn(
        { err: error },
        'Ошибка снятия advisory-лока почты — уничтожаем соединение пула',
      );
      throw error;
    } finally {
      held.client.off('error', held.onError);
      if (destroyClient || held.isBroken()) {
        held.client.release(true);
      } else {
        held.client.release();
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.release().catch(() => undefined);
    await this.pool.end().catch(() => undefined);
  }
}
