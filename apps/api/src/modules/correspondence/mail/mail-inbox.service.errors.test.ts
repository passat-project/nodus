import { describe, expect, it, vi } from 'vitest';

import { MailInboxService } from './mail-inbox.service.js';
import type { MailClient, MailboxStatus } from './mail-client.port.js';
import type { LetterWriteOutcome, MailLetterWriter } from './mail-letter-writer.js';
import { MailReceptionConfig } from './mail-reception.config.js';

interface SourceRow {
  id: string;
  code: string;
  uidValidity: bigint | null;
  lastUid: bigint | null;
  consecutiveFailures: number;
  lastNotifiedAt: Date | null;
  lastError: string | null;
}

function setupInbox(uids: bigint[], writeImpl: () => Promise<LetterWriteOutcome>) {
  const source: SourceRow = {
    id: 'src-1',
    code: 'chancery',
    uidValidity: 111n,
    lastUid: 9n,
    consecutiveFailures: 0,
    lastNotifiedAt: null,
    lastError: null,
  };
  let connected = false;
  const client: MailClient = {
    get connected() {
      return connected;
    },
    async connect() {
      connected = true;
    },
    async close() {
      connected = false;
    },
    async status(): Promise<MailboxStatus> {
      return { uidValidity: 111n, uidNext: 500n, exists: uids.length };
    },
    searchAfter: async (after: bigint) => uids.filter((uid) => uid > after),
    maxUid: async () => uids[uids.length - 1] ?? 0n,
    async source() {
      throw new Error('unused');
    },
    async internalDateOf() {
      return new Date();
    },
    onExists: () => true,
    onClose: () => undefined,
  };
  const placeholderSpy = vi.fn(
    async (uid: bigint, onLastUid: (tx: unknown, done: bigint) => Promise<void>) => {
      await onLastUid({}, uid);
    },
  );
  const writer = {
    write: vi.fn(writeImpl),
    writePoisonPlaceholder: placeholderSpy,
  } as unknown as MailLetterWriter;
  const sourcesRepo = {
    ensure: async () => source,
    initializeCursor: async (_id: string, uv: bigint, uid: bigint) => {
      source.uidValidity = uv;
      source.lastUid = uid;
    },
    resetCursor: async (_id: string, uv: bigint) => {
      source.uidValidity = uv;
      source.lastUid = 0n;
    },
    advanceCursor: async (_tx: unknown, _id: string, uid: bigint) => {
      source.lastUid = uid;
    },
    recordSuccess: async () => {
      source.consecutiveFailures = 0;
      source.lastError = null;
    },
    recordFailure: async (_code: string, msg: string) => {
      source.consecutiveFailures += 1;
      source.lastError = msg;
      return source;
    },
  };
  const service = new MailInboxService(
    client,
    writer,
    { isEnabled: async () => true } as never,
    new MailReceptionConfig({
      MAIL_IMAP_HOST: 'imap.test',
      MAIL_IMAP_USER: 'u',
      MAIL_IMAP_PASSWORD: 'p',
    }),
    sourcesRepo as never,
    { tryAcquire: async () => true, release: async () => undefined } as never,
    {
      run: async (cb: (tx: unknown) => Promise<void>) =>
        cb({ mailSource: { update: async () => source } }),
    } as never,
    { emit: async () => undefined } as never,
    { setContext() {}, info() {}, warn() {}, error() {} } as never,
  );
  return { service, source, placeholderSpy };
}

/** Unit-тесты устойчивости приёма почты при сбоях и дубликатах (W2-09, W2-12). */
describe('MailInboxService: обработка сбоев и курсор (W2-09, W2-12)', () => {
  it('инфраструктурный сбой (ECONNRESET) не сдвигает курсор даже после 6 попыток (W2-09)', async () => {
    const netErr = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const { service, source } = setupInbox([10n, 11n], async () => {
      throw netErr;
    });

    for (let i = 0; i < 6; i += 1) {
      await expect(service.sync('poll')).rejects.toThrow('socket hang up');
    }
    expect(source.lastUid).toBe(9n);
    expect(source.consecutiveFailures).toBe(6);
  });

  it('повторяющийся сбой парсинга одного письма после 5 попыток создаёт заглушку и не сбрасывает счётчик ошибок (W2-09)', async () => {
    const { service, source, placeholderSpy } = setupInbox([10n], async () => {
      throw new Error('corrupt mime payload');
    });

    for (let i = 0; i < 4; i += 1) {
      await expect(service.sync('poll')).rejects.toThrow('corrupt mime payload');
      expect(source.lastUid).toBe(9n);
    }
    const res = await service.sync('poll');
    expect(res.ran).toBe(true);
    expect(placeholderSpy).toHaveBeenCalledTimes(1);
    expect(source.lastUid).toBe(10n);
    expect(source.consecutiveFailures).toBe(4);
  });

  it('дубликаты и пропущенные UID фиксируют сдвиг курсора в БД (W2-12)', async () => {
    const { service, source } = setupInbox([20n, 21n, 22n], async () => ({
      advance: true,
      created: false,
    }));

    const res = await service.sync('poll');
    expect(res).toEqual({ ran: true, created: 0, skipped: false });
    expect(source.lastUid).toBe(22n);
  });
});
