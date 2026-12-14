import { afterEach, describe, expect, it, vi } from 'vitest';

import { BlobVanishedRetryError } from '../storage/file-blobs.repository.js';
import {
  ATTEMPT_KEY,
  FILE_ID,
  SAVE_URL,
  makeFile,
  makeHarness,
  makeVersionRow,
  mockFetchOk,
} from './office-callback.test-helpers.js';

/** Гонка сохранений ONLYOFFICE (AUD-015, #866): замок строки файла,
 *  уникальный ключ объекта попытки, дедуп и компенсация в транзакции. */
describe('OfficeCallbackService: гонка сохранений (AUD-015)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockFetchPerCall(contentLength: number): ReturnType<typeof vi.fn> {
    // Новый стрим на КАЖДЫЙ вызов: параллельные сохранения читают тело дважды.
    return vi.fn(async () => ({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.close();
        },
      }),
      headers: new Map([['content-length', String(contentLength)]]) as unknown as Headers,
      status: 200,
    }));
  }

  it('два параллельных колбэка загружают объекты по РАЗНЫМ ключам', async () => {
    vi.stubGlobal('fetch', mockFetchPerCall(2));
    const h = makeHarness(makeFile(1));
    await Promise.all([
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        lastsave: '2026-09-28T20:00:00.000Z',
      }),
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        lastsave: '2026-09-28T20:05:00.000Z',
      }),
    ]);
    const keys = h.mocks.put.mock.calls.map((call) => call[0]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key).toMatch(ATTEMPT_KEY);
  });

  it('дедуп внутри транзакции: устаревшее чтение до неё не плодит версию', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    // До транзакции — снимок v1 без версий; под замком строка уже v2 с тем же
    // lastsave: решение принимается по свежему состоянию, объект убирается.
    const h = makeHarness(makeFile(1), []);
    h.mocks.lockForSave.mockResolvedValue({
      file: makeFile(2),
      latest: makeVersionRow(2, `${FILE_ID}.v1`, '2026-09-28T20:00:00.000Z'),
    });
    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      lastsave: '2026-09-28T20:00:00.000Z',
    });
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.put).toHaveBeenCalledTimes(1);
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
  });

  it('версия с тем же ключом, но ДРУГИМ lastsave — не повтор: сохранение не теряется (флак интеграции)', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    // Параллельный колбэк обогнал нас между чтением файла (v1) и быстрой проверкой:
    // версия v2 уже стоит под тем же ключом сессии DS, но с другим lastsave.
    const h = makeHarness(makeFile(1), []);
    h.mocks.findVersion.mockResolvedValue(
      makeVersionRow(2, `${FILE_ID}.v1`, '2026-09-28T20:00:00.000Z'),
    );
    h.mocks.lockForSave.mockResolvedValue({
      file: makeFile(2),
      latest: makeVersionRow(2, `${FILE_ID}.v1`, '2026-09-28T20:00:00.000Z'),
    });
    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      lastsave: '2026-09-28T20:05:00.000Z',
    });
    expect(h.mocks.saveVersion).toHaveBeenCalledTimes(1);
    expect(h.mocks.saveVersion.mock.calls[0]?.[1]).toMatchObject({ version: 3 });
  });

  it('повтор без lastsave при уже сохранённой версии того же ключа — дедуп до скачивания', async () => {
    const fetchSpy = mockFetchOk(2);
    vi.stubGlobal('fetch', fetchSpy);
    const h = makeHarness(makeFile(1), []);
    h.mocks.findVersion.mockResolvedValue(makeVersionRow(2, `${FILE_ID}.v1`, null));
    await h.service.handle(FILE_ID, { status: 2, key: `${FILE_ID}.v1`, url: SAVE_URL });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
  });

  it('параллельный ретрай без lastsave под замком — не создаёт дубль, объект убран (#1451)', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    // Оба ретрая пришли до записи v2 (снимок file.version = 1, expectedVersion = 2);
    // второй вошёл в замок, когда первый уже записал v2 под тем же ключом без lastsave.
    const h = makeHarness(makeFile(1), []);
    h.mocks.lockForSave.mockResolvedValue({
      file: makeFile(2),
      latest: makeVersionRow(2, `${FILE_ID}.v1`, null),
    });
    await h.service.handle(FILE_ID, { status: 2, key: `${FILE_ID}.v1`, url: SAVE_URL });
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
  });

  it('устаревший ключ по свежей строке под замком — подтверждение, объект убран', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    // До транзакции файл v1 (ключ совпадает); пока скачивали, сохранение ушло
    // на v2 под ключом следующей сессии DS: колбэк подтверждаем без версии.
    const h = makeHarness(makeFile(1), []);
    h.mocks.lockForSave.mockResolvedValue({
      file: makeFile(2),
      latest: makeVersionRow(2, `${FILE_ID}.v2`, '2026-09-28T20:05:00.000Z'),
    });
    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      lastsave: '2026-09-28T20:00:00.000Z',
    });
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
  });

  it('откат транзакции удаляет загруженный объект (компенсация)', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile(1));
    h.mocks.saveVersion.mockRejectedValue(new Error('db down'));
    await expect(
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        lastsave: '2026-09-28T20:00:00.000Z',
      }),
    ).rejects.toThrow('db down');
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
  });

  it('P2002 при записи версии — «уже сохранено»: подтверждение и уборка объекта', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile(1));
    h.mocks.saveVersion.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    );
    await expect(
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        lastsave: '2026-09-28T20:00:00.000Z',
      }),
    ).resolves.toBeUndefined();
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
    expect(h.mocks.append).not.toHaveBeenCalled();
    expect(h.mocks.enqueuePdf).not.toHaveBeenCalled();
  });

  it('файл удалён между чтением и транзакцией — подтверждение без версии, объект убран', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile(1));
    h.mocks.lockForSave.mockResolvedValue(null);
    await expect(
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        lastsave: '2026-09-28T20:00:00.000Z',
      }),
    ).resolves.toBeUndefined();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.remove).toHaveBeenCalledWith([h.mocks.put.mock.calls[0]?.[0]]);
  });

  it('fast-path дубль CAS при отказе сохранения НЕ удаляет существующий чужой блоб (инвариант C3)', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile(1));
    h.mocks.findActiveBySha256.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000099',
      bucket: 'nodus-files',
      sha256: 'a'.repeat(64),
      storageKey: 'files/blobs/aa/aa/existing',
      size: 2,
      state: 'active',
    });
    h.mocks.lockForSave.mockResolvedValue(null);

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      lastsave: '2026-09-28T20:00:00.000Z',
    });

    expect(h.mocks.put).not.toHaveBeenCalled();
    expect(h.mocks.remove).not.toHaveBeenCalled();
  });

  it('гонка fast-path: исчезновение active-блоба (BlobVanishedRetryError) повторяет попытку с загрузкой в SILO', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile(1));
    h.mocks.findActiveBySha256.mockResolvedValueOnce({
      id: '00000000-0000-4000-8000-000000000099',
      bucket: 'nodus-files',
      sha256: 'a'.repeat(64),
      storageKey: 'files/blobs/aa/aa/existing',
      size: 2,
      state: 'active',
    });
    h.mocks.ensureActiveInTx.mockRejectedValueOnce(new BlobVanishedRetryError('a'.repeat(64)));

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      lastsave: '2026-09-28T20:00:00.000Z',
    });

    expect(h.mocks.put).toHaveBeenCalledTimes(1);
    expect(h.mocks.saveVersion).toHaveBeenCalledTimes(1);
    expect(h.mocks.remove).not.toHaveBeenCalled();
  });
});
