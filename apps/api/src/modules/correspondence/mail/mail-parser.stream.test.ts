import { WriteStream, createReadStream } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { waitForStreamsClosed } from './mail-parser.helpers.js';
import { MailParserService } from './mail-parser.service.js';

const FIXTURES = join(import.meta.dirname, 'fixtures');

/**
 * Тесты потокового спулинга вложений в `workDir`, backpressure и закрытия
 * файловых потоков в `MailParserService` (вынесено из `mail-parser.service.test.ts` по I5).
 */
describe('MailParserService: потоковый спул вложений, backpressure и закрытие потоков', () => {
  it('спулит вложения во временные файлы внутри workDir без удержания в RAM', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'nodus-mail-parser-test-'));
    try {
      const service = new MailParserService();
      const outcome = await service.parse(
        createReadStream(join(FIXTURES, 'reply-cid.eml')),
        async () => true,
        { emlSizeBytes: 50_000_000, workDir },
      );
      expect(outcome.skipped).toBe(false);
      expect(outcome.mail!.parseIssue).toBe(false);
      expect(outcome.mail!.attachments.length).toBeGreaterThanOrEqual(2);
      for (const att of outcome.mail!.attachments) {
        expect(att.content).toBeNull();
        expect(att.filePath).toBeTruthy();
        expect(att.filePath!.startsWith(workDir)).toBe(true);
        const bytes = await readFile(att.filePath!);
        expect(bytes.length).toBe(att.size);
        expect(bytes.length).toBeGreaterThan(0);
      }
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('корректно закрывает временные файлы вложений при дубле Message-ID в режиме workDir', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'nodus-mail-parser-dup-'));
    try {
      const service = new MailParserService();
      const outcome = await service.parse(
        createReadStream(join(FIXTURES, 'attachments-51.eml')),
        async () => false,
        { workDir },
      );
      expect(outcome.skipped).toBe(true);
      expect(outcome.mail).toBeNull();
    } finally {
      // Если бы WriteStream остался открытым, на Windows rm упал бы с EBUSY.
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('maxAttachments ограничивает число файлов на диске и выставляет attachmentsTruncated', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'nodus-mail-parser-cap-'));
    try {
      const service = new MailParserService();
      const outcome = await service.parse(
        createReadStream(join(FIXTURES, 'attachments-51.eml')),
        async () => true,
        { workDir, maxAttachments: 3 },
      );
      expect(outcome.skipped).toBe(false);
      expect(outcome.mail!.attachments).toHaveLength(3);
      expect(outcome.mail!.attachmentsTruncated).toBe(true);
      // На диске созданы ровно 3 файла — остальные 48 слиты без записи.
      const files = await readdir(workDir);
      expect(files).toHaveLength(3);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('waitForStreamsClosed ждёт событие close незакрытых потоков и не зависает при защитном таймауте', async () => {
    const openStream = new Readable({ read() {} });
    let resolved = false;
    const waitPromise = waitForStreamsClosed([openStream]).then(() => {
      resolved = true;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);
    openStream.destroy();
    await waitPromise;
    expect(resolved).toBe(true);

    // Защитный таймаут 2 с для зависшего потока, который никогда не эмитит `close`.
    vi.useFakeTimers();
    try {
      const stuck = { closed: false, once: vi.fn() } as unknown as Readable;
      let stuckResolved = false;
      const stuckPromise = waitForStreamsClosed([stuck]).then(() => {
        stuckResolved = true;
      });
      await vi.advanceTimersByTimeAsync(2_000);
      await stuckPromise;
      expect(stuckResolved).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ошибка чтения raw после headers не обходит дедуп Message-ID и возвращает skipped=true для дубля', async () => {
    const service = new MailParserService();
    const raw = new Readable({ read() {} });
    let resolveDup!: (allow: boolean) => void;
    let headersReady!: () => void;
    const headersSeenPromise = new Promise<void>((resolve) => {
      headersReady = resolve;
    });
    const parsePromise = service.parse(raw, async () => {
      headersReady();
      return new Promise<boolean>((resolve) => {
        resolveDup = resolve;
      });
    });
    // Подаём заголовки с Message-ID и тело > 64 КБ, чтобы mailsplit отдал headers, затем роняем raw ДО ответа onHeaders.
    raw.push(
      `From: a@b.c\r\nMessage-ID: <dup@test.by>\r\nSubject: Тест\r\n\r\n${'x'.repeat(70_000)}`,
    );
    await headersSeenPromise;
    raw.destroy(new Error('EIO read error'));
    resolveDup(false);
    const outcome = await parsePromise;
    expect(outcome).toEqual({ skipped: true, mail: null });
  });

  it('ошибка WriteStream в состоянии backpressure снимает паузу с data.content и не зависает до таймаута', async () => {
    const workDir = await mkdtemp(join(tmpdir(), 'nodus-mail-parser-bp-'));
    const eml = [
      'From: a@b.c',
      'Subject: Большое вложение',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="BP"',
      '',
      '--BP',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      'Текст письма',
      '--BP',
      'Content-Type: application/octet-stream; name="big.bin"',
      'Content-Disposition: attachment; filename="big.bin"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.alloc(200 * 1024, 0x41).toString('base64'),
      '--BP--',
      '',
    ].join('\r\n');
    const writeSpy = vi.spyOn(WriteStream.prototype, 'write').mockImplementation(function (
      this: WriteStream,
    ) {
      // Имитируем backpressure (return false) и последующую ошибку диска WriteStream.
      queueMicrotask(() => this.destroy(new Error('ENOSPC: no space left on device')));
      return false;
    });
    try {
      const started = Date.now();
      const service = new MailParserService();
      const outcome = await service.parse(Readable.from([Buffer.from(eml)]), async () => true, {
        workDir,
        timeoutMs: 30_000,
      });
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(outcome.skipped).toBe(false);
      expect(outcome.mail!.parseIssue).toBe(true);
      expect(outcome.mail!.attachments).toHaveLength(0);
    } finally {
      writeSpy.mockRestore();
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
