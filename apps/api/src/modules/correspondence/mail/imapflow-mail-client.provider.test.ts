import { PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const imapMock = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  const instances: FakeImapFlow[] = [];
  let nextMailboxOpenError: Error | null = null;
  let nextMailboxOpenDeferred: Promise<void> | null = null;

  class FakeImapFlow {
    usable = false;
    private readonly listeners = new Map<string, Listener[]>();
    readonly connect = vi.fn(async () => {
      this.usable = true;
    });
    readonly mailboxOpen = vi.fn(async () => {
      if (nextMailboxOpenDeferred) {
        const pending = nextMailboxOpenDeferred;
        nextMailboxOpenDeferred = null;
        await pending;
      }
      if (nextMailboxOpenError) {
        const err = nextMailboxOpenError;
        nextMailboxOpenError = null;
        throw err;
      }
    });
    readonly logout = vi.fn(async () => {
      this.usable = false;
      this.emit('close');
    });
    readonly close = vi.fn(() => {
      this.usable = false;
      this.emit('close');
    });
    constructor() {
      instances.push(this);
    }
    on(event: string, listener: Listener): this {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
      return this;
    }
    removeAllListeners(event: string): this {
      this.listeners.delete(event);
      return this;
    }
    emit(event: string, ...args: unknown[]): boolean {
      const list = this.listeners.get(event) ?? [];
      for (const listener of list) listener(...args);
      return list.length > 0;
    }
  }

  return {
    instances,
    FakeImapFlow,
    failNextMailboxOpen(err: Error) {
      nextMailboxOpenError = err;
    },
    deferNextMailboxOpen(): () => void {
      let release!: () => void;
      nextMailboxOpenDeferred = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
});

vi.mock('imapflow', () => ({ ImapFlow: imapMock.FakeImapFlow }));

import { ImapFlowMailClientProvider } from './imapflow-mail-client.provider.js';
import { MailReceptionConfig } from './mail-reception.config.js';

/**
 * Тесты жизненного цикла блокировки ящика в `ImapFlowMailClientProvider.source`:
 * lock должен удерживаться на всё время чтения потока `content` и освобождаться
 * ровно один раз через `release()` (или при сбое / закрытии потока).
 */
describe('ImapFlowMailClientProvider.source: удержание IMAP-лока до конца стрима', () => {
  /** Создаёт провайдер с подменённым внутренним клиентом ImapFlow. */
  function createProvider(fakeClient: Record<string, unknown>): ImapFlowMailClientProvider {
    const provider = new ImapFlowMailClientProvider(
      new MailReceptionConfig({
        MAIL_IMAP_HOST: 'imap.test',
        MAIL_IMAP_USER: 'chancery',
        MAIL_IMAP_PASSWORD: 'secret',
      }),
    );
    (provider as unknown as { client: unknown }).client = fakeClient;
    return provider;
  }

  it('не освобождает lock до вызова release()/завершения чтения и идемпотентен при повторном вызове', async () => {
    const lockRelease = vi.fn();
    const content = new PassThrough();
    const download = vi.fn(async () => ({ meta: { expectedSize: 84_000_000 }, content }));
    const provider = createProvider({
      usable: true,
      getMailboxLock: vi.fn(async () => ({ release: lockRelease })),
      download,
    });

    const stream = await provider.source(42n, 200 * 1024 * 1024);
    expect(stream).not.toBeNull();
    expect(stream!.expectedSize).toBe(84_000_000);
    expect(download).toHaveBeenCalledWith(42n, undefined, {
      uid: true,
      maxBytes: 200 * 1024 * 1024,
      chunkSize: 1024 * 1024,
    });
    // Критично: пока поток не прочитан, блокировка INBOX ещё удерживается!
    expect(lockRelease).not.toHaveBeenCalled();

    // Симулируем чтение и явное освобождение в finally потребителя.
    content.end(Buffer.from('RFC822 body'));
    const chunks: Buffer[] = [];
    for await (const chunk of stream!.content) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('RFC822 body');

    stream!.release();
    stream!.release();
    expect(lockRelease).toHaveBeenCalledTimes(1);
  });

  it('освобождает lock немедленно, если download вернул пустой content или бросил ошибку', async () => {
    const lockRelease1 = vi.fn();
    const providerEmpty = createProvider({
      usable: true,
      getMailboxLock: vi.fn(async () => ({ release: lockRelease1 })),
      download: vi.fn(async () => ({ meta: undefined, content: undefined })),
    });
    expect(await providerEmpty.source(1n, 1024)).toBeNull();
    expect(lockRelease1).toHaveBeenCalledTimes(1);

    const lockRelease2 = vi.fn();
    const providerErr = createProvider({
      usable: true,
      getMailboxLock: vi.fn(async () => ({ release: lockRelease2 })),
      download: vi.fn(async () => {
        throw new Error('IMAP connection reset');
      }),
    });
    await expect(providerErr.source(2n, 1024)).rejects.toThrow('IMAP connection reset');
    expect(lockRelease2).toHaveBeenCalledTimes(1);
  });

  it('release() на недочитанном потоке сначала уничтожает content, затем отпускает lock', async () => {
    const order: string[] = [];
    const content = new PassThrough();
    const origDestroy = content.destroy.bind(content);
    vi.spyOn(content, 'destroy').mockImplementation((...args) => {
      order.push('destroy');
      return origDestroy(...args);
    });
    const provider = createProvider({
      usable: true,
      getMailboxLock: vi.fn(async () => ({
        release: () => order.push('lock.release'),
      })),
      download: vi.fn(async () => ({ meta: { expectedSize: 1000 }, content })),
    });

    const stream = await provider.source(7n, 1000);
    expect(stream).not.toBeNull();
    stream!.release();
    stream!.release();
    expect(content.destroyed).toBe(true);
    expect(order).toEqual(['destroy', 'lock.release']);
  });
});

describe('ImapFlowMailClientProvider: connect, close и onModuleDestroy', () => {
  beforeEach(() => {
    imapMock.instances.length = 0;
  });

  function makeConfiguredProvider(): ImapFlowMailClientProvider {
    return new ImapFlowMailClientProvider(
      new MailReceptionConfig({
        MAIL_IMAP_HOST: 'imap.test',
        MAIL_IMAP_USER: 'chancery',
        MAIL_IMAP_PASSWORD: 'secret',
      }),
    );
  }

  it('close() сохраняет exists/close колбэки для toggle off→on, а onModuleDestroy() их сбрасывает', async () => {
    const provider = makeConfiguredProvider();
    const onExists = vi.fn();
    const onClose = vi.fn();
    provider.onExists(onExists);
    provider.onClose(onClose);

    await provider.connect();
    const first = imapMock.instances[0]!;
    expect(provider.connected).toBe(true);

    // Штатный close() не запускает ложный onClose и сохраняет подписки.
    await provider.close();
    expect(provider.connected).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    // Повторное подключение после toggle off→on восстанавливает IDLE и реконнект.
    await provider.connect();
    const second = imapMock.instances[1]!;
    second.emit('exists', { path: 'INBOX' });
    expect(onExists).toHaveBeenCalledTimes(1);

    // Неожиданный разрыв живого клиента вызывает onClose.
    second.emit('close');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(first.logout).toHaveBeenCalledTimes(1);

    // После onModuleDestroy() колбэки сброшены.
    await provider.connect();
    const third = imapMock.instances[2]!;
    await provider.onModuleDestroy();
    third.emit('exists', { path: 'INBOX' });
    third.emit('close');
    expect(onExists).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('при ошибке mailboxOpen в connect() закрывает локальный клиент и не сохраняет битый this.client', async () => {
    const provider = makeConfiguredProvider();
    const onClose = vi.fn();
    provider.onClose(onClose);
    imapMock.failNextMailboxOpen(new Error('INBOX select failed'));

    await expect(provider.connect()).rejects.toThrow('INBOX select failed');
    const failedClient = imapMock.instances[0]!;
    expect(provider.connected).toBe(false);
    expect(failedClient.logout).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('при close() во время незавершённого connect()/mailboxOpen закрывает локальный клиент по generation и отклоняет connect()', async () => {
    const provider = makeConfiguredProvider();
    const onClose = vi.fn();
    provider.onClose(onClose);
    const releaseMailboxOpen = imapMock.deferNextMailboxOpen();

    const connectPromise = provider.connect();
    await vi.waitFor(() => expect(imapMock.instances).toHaveLength(1));
    const pendingClient = imapMock.instances[0]!;
    await vi.waitFor(() => expect(pendingClient.mailboxOpen).toHaveBeenCalledTimes(1));

    // Пока mailboxOpen висит, прилетает close() — поколение инкрементируется.
    await provider.close();
    releaseMailboxOpen();
    await expect(connectPromise).rejects.toThrow('IMAP connection aborted by close()');

    expect(provider.connected).toBe(false);
    expect(pendingClient.logout).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('если старый client стал unusable без события close, connect() явно закрывает его до создания нового', async () => {
    const provider = makeConfiguredProvider();
    const onClose = vi.fn();
    provider.onClose(onClose);

    await provider.connect();
    const staleClient = imapMock.instances[0]!;
    staleClient.usable = false;

    await provider.connect();
    expect(staleClient.close).toHaveBeenCalledTimes(1);
    expect(imapMock.instances).toHaveLength(2);
    expect(provider.connected).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });
});
