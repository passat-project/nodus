import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { SignedUrlService } from '../../core/crypto/signed-url.service.js';
import { FilesController } from './files.controller.js';

/**
 * Контент по подписи (#1007): флаг `office=1` входит в ресурс подписи —
 * к обычной ссылке его не добавить; ветка нормализации читает не больше
 * потолка и не буферизует HEAD. Живой путь — integration-тест
 * `files-content-office.integration.test.ts`, здесь — границы хендлера.
 */

const SECRET = 'test-secret-32-chars-aaaaaaaaaaaa';
const FILE_ID = '00000000-0000-4000-8000-00000000000f';

const file = {
  id: FILE_ID,
  ownerId: '00000000-0000-4000-8000-000000000001',
  bucket: 'nodus-test-files',
  key: `files/${FILE_ID}`,
  version: 1,
  name: 'smeta.txt',
  mime: 'text/plain',
  size: 10,
  scanStatus: 'pending' as const,
  derivedFrom: null,
  createdAt: new Date(),
};

function setup(fileOverrides: Partial<typeof file> = {}) {
  const repository = {
    findById: vi.fn(async () => ({ ...file, ...fileOverrides })),
    findVersion: vi.fn(),
  };
  const driver = {
    get: vi.fn(async () => Readable.from([Buffer.from('Смета: 100\n')])),
  };
  const derivatives = {
    find: vi.fn(async () => ({
      status: 'ready',
      key: `deriv/${FILE_ID}.pdf`,
      size: 123,
    })),
  };
  const signedUrls = new SignedUrlService({ STORAGE_URL_SECRET: SECRET });
  const controller = new FilesController(
    repository as never,
    derivatives as never,
    driver as never,
    signedUrls,
  );
  return { controller, repository, derivatives, driver, signedUrls };
}

function makeReply() {
  const headers: Record<string, string | number> = {};
  const reply = {
    header: vi.fn((key: string, value: string | number) => {
      headers[key] = value;
      return reply;
    }),
    status: vi.fn(() => reply),
    send: vi.fn(),
    getHeaders: () => ({}),
    hijack: vi.fn(),
    raw: {
      writableEnded: false,
      writeHead: vi.fn(),
      end: vi.fn(),
    },
  };
  return { reply, headers };
}

const queryOf = (url: string) => {
  const params = new URL(url, 'http://portal').searchParams;
  return {
    exp: Number(params.get('exp')),
    sig: params.get('sig') ?? '',
    ...(params.get('v') ? { v: Number(params.get('v')) } : {}),
    ...(params.get('office') ? { office: '1' as const } : {}),
  };
};

const requestOf = (method: 'GET' | 'HEAD' = 'GET') => ({ method, headers: {} }) as never;

describe('FilesController.content — подпись office (#1007)', () => {
  it('обычная ссылка с добавленным office=1 — 401, файл не читается', async () => {
    const { controller, driver, signedUrls } = setup();
    const { reply } = makeReply();
    const query = { ...queryOf(signedUrls.fileContentUrl(FILE_ID)), office: '1' as const };

    await expect(
      controller.content(FILE_ID, query, requestOf(), reply as never),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(driver.get).not.toHaveBeenCalled();
  });

  it('подписанный office=1 отдаёт UTF-8+BOM как text/plain', async () => {
    const { controller, driver, signedUrls } = setup();
    const { reply, headers } = makeReply();
    const query = queryOf(signedUrls.fileContentUrl(FILE_ID, { office: true }));

    await controller.content(FILE_ID, query, requestOf(), reply as never);

    expect(driver.get).toHaveBeenCalledOnce();
    expect(headers['Content-Type']).toBe('text/plain; charset=utf-8');
    const body = vi.mocked(reply.send).mock.calls[0]?.[0] as Buffer;
    expect(body.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(body.subarray(3).toString('utf-8')).toBe('Смета: 100\n');
  });

  it('объект больше потолка при малом size в БД — 413 без чтения до конца', async () => {
    const { controller, driver, signedUrls } = setup({ size: 10 });
    const stream = Readable.from([
      Buffer.alloc(4 * 1024 * 1024, 0x61),
      Buffer.alloc(4 * 1024 * 1024, 0x61),
    ]);
    driver.get.mockResolvedValueOnce(stream);
    const { reply } = makeReply();
    const query = queryOf(signedUrls.fileContentUrl(FILE_ID, { office: true }));

    await expect(
      controller.content(FILE_ID, query, requestOf(), reply as never),
    ).rejects.toMatchObject({ code: 'FILE_OFFICE_TOO_LARGE' });
    expect(stream.destroyed).toBe(true);
    expect(reply.send).not.toHaveBeenCalled();
  });

  it('параллельные нормализации сверх потолка процесса — 429', async () => {
    const { controller, driver, signedUrls } = setup();
    const releases: Array<() => void> = [];
    driver.get.mockImplementation(async () => {
      const stream = new Readable({
        read() {
          releases.push(() => {
            stream.push(Buffer.from('x'));
            stream.push(null);
          });
        },
      });
      return stream;
    });
    const query = queryOf(signedUrls.fileContentUrl(FILE_ID, { office: true }));
    const running = Array.from({ length: 4 }, () =>
      controller.content(FILE_ID, query, requestOf(), makeReply().reply as never),
    );
    await vi.waitFor(() => expect(driver.get).toHaveBeenCalledTimes(4));

    await expect(
      controller.content(FILE_ID, query, requestOf(), makeReply().reply as never),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    for (const release of releases) release();
    await Promise.all(running);

    // Слот освобождён: следующая нормализация снова проходит (иначе счётчик
    // не вернулся бы в ноль и все последующие запросы получали 429).
    driver.get.mockResolvedValueOnce(Readable.from([Buffer.from('tail')]));
    const { reply } = makeReply();
    await controller.content(FILE_ID, query, requestOf(), reply as never);
    expect(reply.send).toHaveBeenCalledOnce();
  });

  it('HEAD с подписанным office=1 не читает объект', async () => {
    const { controller, driver, signedUrls } = setup();
    const { reply } = makeReply();
    const query = queryOf(signedUrls.fileContentUrl(FILE_ID, { office: true }));

    await controller.content(FILE_ID, query, requestOf('HEAD'), reply as never);

    expect(driver.get).not.toHaveBeenCalled();
    expect(reply.raw.writeHead).toHaveBeenCalledOnce();
  });

  it('derivative отвечает 304 Not Modified при совпадении If-None-Match (#1431)', async () => {
    const { controller, driver, signedUrls } = setup();
    const { reply } = makeReply();
    const url = signedUrls.fileDerivativeUrl(FILE_ID, 'pdf');
    const query = queryOf(url);
    const req = {
      method: 'GET',
      headers: { 'if-none-match': `"${FILE_ID}-v1-deriv-pdf"` },
    } as never;

    await controller.derivative(FILE_ID, 'pdf', query, req, reply as never);

    expect(reply.status).toHaveBeenCalledWith(304);
    expect(reply.send).toHaveBeenCalledWith();
    expect(driver.get).not.toHaveBeenCalled();
  });
});
