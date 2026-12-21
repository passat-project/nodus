import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FILE_ID,
  SAVE_URL,
  makeFile,
  makeHarness,
  mockFetchOk,
} from './office-callback.test-helpers.js';

/**
 * #356: вторая линия после команды drop — колбэк сохранения не создаёт
 * версию, если в документ правили только уволенные. Источник состава —
 * реестр сессий, а не `body.users` (для status 2/6 это последний редактор).
 */
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OfficeCallbackService: редакторы-уволенные (#356)', () => {
  it('в реестре только уволенный — версия не создаётся', async () => {
    const h = makeHarness(makeFile());
    const dead = '00000000-0000-0000-0000-000000000042';
    h.mocks.editorsOf.mockResolvedValueOnce([dead]);
    h.mocks.filterActiveUserIds.mockResolvedValueOnce([]);

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
    });

    expect(h.mocks.filterActiveUserIds).toHaveBeenCalledWith([dead]);
    expect(h.mocks.put).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_save_rejected',
        entityId: FILE_ID,
        details: expect.objectContaining({ reason: 'editors_deactivated' }),
      }),
    );
  });

  it('в реестре есть активный соавтор с правом правки — сохранение проходит', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile());
    const dead = '00000000-0000-0000-0000-000000000042';
    const alive = '00000000-0000-0000-0000-000000000043';
    h.mocks.editorsOf.mockResolvedValueOnce([dead, alive]);
    h.mocks.filterActiveUserIds.mockResolvedValue([alive]);
    h.mocks.accessCheck.mockResolvedValue({ canView: true, canEdit: true });

    await h.service.handle(FILE_ID, {
      status: 6,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
    });

    expect(h.mocks.saveVersion).toHaveBeenCalledTimes(1);
  });

  it('реестр недоступен — fail-closed 503 без сохранения (#1709)', async () => {
    vi.stubGlobal('fetch', mockFetchOk(2));
    const h = makeHarness(makeFile());
    h.mocks.editorsOf.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      h.service.handle(FILE_ID, {
        status: 6,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
      }),
    ).rejects.toMatchObject({ httpStatus: 503 });

    expect(h.mocks.filterActiveUserIds).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
  });

  it('неизменяемый файл (immutable=true, #464 security) отклоняет сохранение до скачивания и в гонке под замком', async () => {
    const h = makeHarness(makeFile());
    h.mocks.accessCheck.mockResolvedValueOnce({
      canView: true,
      canEdit: false,
      immutable: true,
    });

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      users: ['u-1'],
    });

    expect(h.mocks.put).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_save_rejected',
        entityId: FILE_ID,
        details: expect.objectContaining({ reason: 'file_immutable' }),
      }),
    );

    // Гонка: до скачивания файл был редактируемым, но после скачивания стал immutable (до stageBufferForCommit).
    vi.stubGlobal('fetch', mockFetchOk(2));
    h.mocks.accessCheck
      .mockResolvedValueOnce({ canView: true, canEdit: true, immutable: false })
      .mockResolvedValueOnce({ canView: true, canEdit: false, immutable: true });
    h.mocks.append.mockClear();

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      users: ['u-1'],
    });

    expect(h.mocks.put).not.toHaveBeenCalled();
    expect(h.mocks.remove).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_save_rejected',
        entityId: FILE_ID,
        details: expect.objectContaining({ reason: 'file_immutable' }),
      }),
    );
  });

  it('при ошибке downloadOfficeSave ключ activeEditKey (clearActiveEditKey) НЕ очищается', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    const file = makeFile();
    const h = makeHarness(file);

    await expect(
      h.service.handle(FILE_ID, {
        status: 2,
        key: `${FILE_ID}.v1`,
        url: SAVE_URL,
        users: [file.ownerId],
      }),
    ).rejects.toThrow(/download failed/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.mocks.clearActiveEditKey).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
  });

  it('запрещённый в контексте файл (deny=true, #464 security) отклоняет сохранение до скачивания', async () => {
    const h = makeHarness(makeFile());
    h.mocks.accessCheck.mockResolvedValueOnce({
      canView: false,
      canEdit: false,
      deny: true,
    });

    await h.service.handle(FILE_ID, {
      status: 2,
      key: `${FILE_ID}.v1`,
      url: SAVE_URL,
      users: ['u-1'],
    });

    expect(h.mocks.put).not.toHaveBeenCalled();
    expect(h.mocks.saveVersion).not.toHaveBeenCalled();
    expect(h.mocks.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_save_rejected',
        entityId: FILE_ID,
        details: expect.objectContaining({ reason: 'file_immutable' }),
      }),
    );
  });
});
