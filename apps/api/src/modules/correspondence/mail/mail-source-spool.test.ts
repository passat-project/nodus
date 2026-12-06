import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MailClient } from './mail-client.port.js';
import { MailLetterWriter } from './mail-letter-writer.js';
import { MailParserService } from './mail-parser.service.js';
import { MailReceptionConfig } from './mail-reception.config.js';
import { HEADER_PREVIEW_MAX_BYTES, spoolMailSource } from './mail-source-spool.js';

/**
 * Unit-тесты надёжности потокового спула исходника письма с IMAP:
 * защита от мёртвых/преждевременно закрытых потоков, тихого усечения `LimitedPassthrough`,
 * ошибок диска и зависаний по watchdog-таймаутам.
 */
describe('spoolMailSource: защита от зависаний, обрывов и тихого усечения', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function withTempPath(run: (emlPath: string, dir: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'nodus-spool-test-'));
    try {
      await run(join(dir, 'letter.eml'), dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it('отклоняет уже уничтоженный, завершённый или ошибочный поток до подписки и освобождает lock', async () => {
    await withTempPath(async (emlPath) => {
      const checkRejected = async (content: Readable, expectedSize: number, errText: string) => {
        const release = vi.fn();
        await expect(
          spoolMailSource({ expectedSize, content, release }, emlPath, { maxBytes: 1024 }),
        ).rejects.toThrow(errText);
        expect(release).toHaveBeenCalledTimes(1);
      };

      const destroyed = new PassThrough();
      destroyed.destroy();
      await checkRejected(destroyed, 10, 'закрыт до начала чтения');

      const errored = new PassThrough();
      errored.on('error', () => undefined);
      errored.destroy(new Error('pre-existing error'));
      await checkRejected(errored, 10, 'pre-existing error');

      const ended = Readable.from([]);
      for await (const chunk of ended) void chunk;
      await checkRejected(ended, 0, 'закрыт до начала чтения');
    });
  });

  it('отклоняет Promise при close без end (никогда не зависает) и освобождает lock', async () => {
    await withTempPath(async (emlPath) => {
      const stream = new PassThrough();
      const release = vi.fn();
      const promise = spoolMailSource({ expectedSize: 100, content: stream, release }, emlPath, {
        maxBytes: 1024,
      });
      stream.write(Buffer.from('partial'));
      // Имитируем внезапный обрыв сокета без `end`.
      stream.destroy();
      await expect(promise).rejects.toThrow('оборвался до завершения');
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('при ошибке WriteStream уничтожает входной поток и освобождает lock', async () => {
    await withTempPath(async (_emlPath, dir) => {
      const stream = new PassThrough();
      const release = vi.fn();
      // Путь указывает на несуществующий подкаталог — createWriteStream упадёт с ENOENT.
      const badPath = join(dir, 'missing-subdir', 'letter.eml');
      await expect(
        spoolMailSource({ expectedSize: 10, content: stream, release }, badPath, {
          maxBytes: 1024,
        }),
      ).rejects.toThrow();
      expect(stream.destroyed).toBe(true);
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('срабатывает watchdog-таймаут без прогресса data и сбрасывается при поступлении чанков', async () => {
    vi.useFakeTimers();
    await withTempPath(async (emlPath) => {
      const stream = new PassThrough();
      const release = vi.fn();
      const promise = spoolMailSource({ expectedSize: 100, content: stream, release }, emlPath, {
        maxBytes: 1024,
        idleTimeoutMs: 1_000,
        maxTimeoutMs: 5_000,
      });
      const rejection = expect(promise).rejects.toThrow('Таймаут ожидания данных');

      // Через 700 мс приходит чанк — сбрасывает idle-таймер.
      await vi.advanceTimersByTimeAsync(700);
      stream.write(Buffer.from('chunk-1'));
      await vi.advanceTimersByTimeAsync(700);
      expect(stream.destroyed).toBe(false);

      // Ещё 400 мс тишины → суммарно > 1000 мс без данных → срабатывает idle watchdog.
      await vi.advanceTimersByTimeAsync(400);
      await rejection;
      expect(stream.destroyed).toBe(true);
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it('сигнализирует превышение потолка по expectedSize (тихое усечение) и по фактическим байтам', async () => {
    await withTempPath(async (emlPath, dir) => {
      const release1 = vi.fn();
      // Поток отдал ровно 10 байт (как после LimitedPassthrough), но expectedSize > maxBytes.
      const bytes1 = await spoolMailSource(
        {
          expectedSize: 20,
          content: Readable.from([Buffer.from('0123456789')]),
          release: release1,
        },
        emlPath,
        { maxBytes: 10 },
      );
      expect(bytes1).toBe(11);
      expect(release1).toHaveBeenCalledTimes(1);
      expect((await readFile(emlPath)).toString('utf8')).toBe('0123456789');

      // Превышение фактическими байтами (при заниженном expectedSize).
      const path2 = join(dir, 'letter2.eml');
      const release2 = vi.fn();
      const bytes2 = await spoolMailSource(
        {
          expectedSize: 5,
          content: Readable.from([Buffer.from('0123456789X')]),
          release: release2,
        },
        path2,
        { maxBytes: 10 },
      );
      expect(bytes2).toBe(11);
      expect(release2).toHaveBeenCalledTimes(1);

      // Если после capped=true вызов content.destroy() эмитит error до закрытия out, возвращаем maxBytes+1.
      const path3 = join(dir, 'letter3.eml');
      const release3 = vi.fn();
      const capErrorStream = new PassThrough();
      const origDestroy = capErrorStream.destroy.bind(capErrorStream);
      vi.spyOn(capErrorStream, 'destroy').mockImplementation((...args) => {
        const res = origDestroy(...args);
        capErrorStream.emit('error', new Error('IMAP download aborted after destroy'));
        return res;
      });
      const capPromise = spoolMailSource(
        { expectedSize: 5, content: capErrorStream, release: release3 },
        path3,
        { maxBytes: 10 },
      );
      capErrorStream.write(Buffer.from('0123456789EXTRA'));
      expect(await capPromise).toBe(11);
      expect(release3).toHaveBeenCalledTimes(1);
    });
  });

  it('при expectedSize > maxBytes читает только заголовки до \\r\\n\\r\\n (или 512 КБ) и немедленно рвёт поток', async () => {
    await withTempPath(async (emlPath, dir) => {
      // 1. 300 МБ письмо из 20 чанков с разрывом `\r\n\r\n` на стыке чанков — выкачиваем только заголовки.
      const maxBytes = 200 * 1024 * 1024;
      const chunks = [
        Buffer.from('From: big@test.by\r\nSubject: Huge 300MB\r\n\r'),
        Buffer.from('\nBODY-START-' + 'A'.repeat(64 * 1024)),
        ...Array.from({ length: 18 }, () => Buffer.alloc(64 * 1024, 0x42)),
      ];
      let pulled = 0;
      const hugeStream = new Readable({
        highWaterMark: 16,
        read() {
          if (pulled < chunks.length) this.push(chunks[pulled++]!);
          else this.push(null);
        },
      });
      const release1 = vi.fn();
      const res1 = await spoolMailSource(
        { expectedSize: 300 * 1024 * 1024, content: hugeStream, release: release1 },
        emlPath,
        { maxBytes },
      );
      expect(res1).toBe(maxBytes + 1);
      expect(hugeStream.destroyed).toBe(true);
      expect(pulled).toBeLessThanOrEqual(3);
      expect(release1).toHaveBeenCalledTimes(1);
      expect((await readFile(emlPath)).toString('utf8')).toBe(
        'From: big@test.by\r\nSubject: Huge 300MB\r\n\r\n',
      );

      // 2. Заголовки без разделителя > HEADER_PREVIEW_MAX_BYTES (512 КБ) — режем ровно на 512 КБ.
      const path2 = join(dir, 'huge-headers.eml');
      const release2 = vi.fn();
      const bigHeaderChunk = Buffer.alloc(HEADER_PREVIEW_MAX_BYTES + 128 * 1024, 0x41);
      const res2 = await spoolMailSource(
        {
          expectedSize: 300 * 1024 * 1024,
          content: Readable.from([bigHeaderChunk]),
          release: release2,
        },
        path2,
        { maxBytes },
      );
      expect(res2).toBe(maxBytes + 1);
      expect((await readFile(path2)).length).toBe(HEADER_PREVIEW_MAX_BYTES);
      expect(release2).toHaveBeenCalledTimes(1);
    });
  });

  it('MailLetterWriter передаёт sourceMaxBytes+1, выбирает PDF по .pdf и уничтожает ReadStream при ошибке save', async () => {
    const saved: { role?: string; name: string }[] = [];
    const createdLetters: Record<string, unknown>[] = [];
    const storage = {
      save: vi.fn(async (input: { name: string }, content: Readable) => {
        for await (const chunk of content) void chunk;
        saved.push({ name: input.name });
        return { fileId: `file-${saved.length}` };
      }),
      remove: vi.fn(async () => undefined),
    };
    const makeWriter = (
      customStorage: unknown,
      config = new MailReceptionConfig({}),
      onEvent?: (payload: Record<string, unknown>) => void,
    ) =>
      new MailLetterWriter(
        {
          mailMessageIdTaken: async () => false,
          create: async (_tx: unknown, data: Record<string, unknown>) => {
            createdLetters.push(data);
            return data;
          },
        } as never,
        { autoReplyTarget: async () => null } as never,
        config,
        { run: async (cb: (tx: unknown) => Promise<void>) => cb({}) } as never,
        {
          emit: async (_tx: unknown, _name: string, payload: Record<string, unknown>) => {
            onEvent?.(payload);
          },
        } as never,
        new MailParserService(),
        customStorage as never,
        {
          resolveTypeByCode: async () => ({ id: 't', workflowId: 'w' }),
          liveStages: async () => [{ id: 's', isInitial: true, systemState: 'backlog' }],
        } as never,
        { activeItemByCode: async () => null } as never,
        { enqueue: vi.fn(async () => void 0) } as never,
      );

    let requestedMaxBytes = 0;
    const rawPdfEml = [
      'From: sender@test.by',
      'Subject: Договор с PDF',
      'Message-ID: <pdf-ext@test.by>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BOUND"',
      '',
      '--BOUND',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'См. вложение',
      '--BOUND',
      'Content-Type: application/octet-stream; name="Contract.PDF"',
      'Content-Disposition: attachment; filename="Contract.PDF"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('%PDF-1.7 body').toString('base64'),
      '--BOUND--',
      '',
    ].join('\r\n');
    const customClient: MailClient = {
      connected: true,
      connect: async () => undefined,
      close: async () => undefined,
      status: async () => ({ uidValidity: 1n, uidNext: 2n, exists: 1 }),
      searchAfter: async () => [1n],
      maxUid: async () => 1n,
      internalDateOf: async () => new Date('2026-10-28T08:30:00Z'),
      onExists: () => true,
      onClose: () => undefined,
      async source(_uid, maxBytes) {
        requestedMaxBytes = maxBytes;
        return {
          expectedSize: Buffer.byteLength(rawPdfEml),
          content: Readable.from([Buffer.from(rawPdfEml)]),
          release: vi.fn(),
        };
      },
    };
    await makeWriter(storage).write(customClient, 21n, async () => undefined);
    expect(requestedMaxBytes).toBe(new MailReceptionConfig({}).sourceMaxBytes + 1);
    const createdRows = (createdLetters[0]!.attachments as { create: { role: string }[] }).create;
    expect(createdRows.some((row) => row.role === 'main')).toBe(true);

    let capturedStream: Readable | null = null;
    const failingStorage = {
      save: vi.fn(async (_input: unknown, stream: Readable) => {
        capturedStream = stream;
        throw new Error('MinIO write error');
      }),
      remove: vi.fn(async () => undefined),
    };
    await expect(
      makeWriter(failingStorage).write(customClient, 22n, async () => undefined),
    ).rejects.toThrow('MinIO write error');
    expect(capturedStream).not.toBeNull();
    expect(capturedStream!.destroyed).toBe(true);

    // Усечённый по потолку `.eml` (emlBytes > sourceMaxBytes): обрезанные вложения не пишутся в S3,
    // письмо получает mailParseIssue=true и mailStorageIncomplete=true.
    createdLetters.length = 0;
    saved.length = 0;
    const tinyConfig = new MailReceptionConfig({});
    Object.defineProperty(tinyConfig, 'sourceMaxBytes', { value: 120 });
    const eventsOnTruncated: Record<string, unknown>[] = [];
    const truncatedWriter = makeWriter(storage, tinyConfig, (payload) => {
      eventsOnTruncated.push(payload);
    });
    await truncatedWriter.write(customClient, 23n, async () => undefined);
    expect(saved).toHaveLength(0);
    expect(createdLetters[0]!.mailParseIssue).toBe(true);
    expect(createdLetters[0]!.mailStorageIncomplete).toBe(true);
    expect(eventsOnTruncated[0]!.fileIds).toEqual([]);
  });
});
