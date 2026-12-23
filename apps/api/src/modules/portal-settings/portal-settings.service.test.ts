import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PORTAL_SETTINGS_EVENTS } from '@nodus/contracts';

import { PortalSettingsService } from './portal-settings.service.js';

/**
 * «Файловые серверы» (#558): пустой/битый список читается как пустой,
 * запись нормализует `\\server\share`, дубли и мусор отклоняются до БД.
 */

describe('PortalSettingsService: файловые серверы', () => {
  const repo = { get: vi.fn(), put: vi.fn() };
  const service = new PortalSettingsService(repo as never);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('нет строки — пустой список, метка «никогда» и подписанный снимок политики', async () => {
    repo.get.mockResolvedValue(null);
    const result = await service.getFileServers();
    expect(result).toMatchObject({
      servers: [],
      updatedAt: new Date(0).toISOString(),
    });
    expect(result.policySnapshot?.payload).toBeTruthy();
    expect(result.policySnapshot?.signature).toBeTruthy();
  });

  it('читает валидные значения, отбрасывает мусор и дубли', async () => {
    repo.get.mockResolvedValue({
      value: {
        servers: [
          '\\\\FS01\\Projects',
          'https://example.com',
          '\\\\fs01\\projects',
          '\\\\FS02\\Docs\\',
        ],
      },
      updatedAt: new Date('2026-11-16T10:00:00.000Z'),
    });
    const result = await service.getFileServers();
    expect(result).toMatchObject({
      servers: ['\\\\FS01\\Projects', '\\\\FS02\\Docs'],
      updatedAt: '2026-11-16T10:00:00.000Z',
    });
    expect(result.policySnapshot?.payload).toBeTruthy();
  });

  it('битая форма в БД — пустой список, не исключение', async () => {
    repo.get.mockResolvedValue({ value: { servers: 'мусор' }, updatedAt: new Date() });
    await expect(service.getFileServers()).resolves.toMatchObject({ servers: [] });
  });

  it('запись нормализует хвостовой слэш и возвращает сохранённое', async () => {
    repo.put.mockResolvedValue({
      value: { servers: ['\\\\FS01\\Projects'] },
      updatedAt: new Date('2026-11-16T10:00:00.000Z'),
    });
    await service.putFileServers(['  \\\\FS01\\Projects\\  ']);
    expect(repo.put).toHaveBeenCalledWith('desktop.fileServers', {
      servers: ['\\\\FS01\\Projects'],
    });
  });

  it('невалидный сервер, путь глубже папки и дубли отклоняются до записи', async () => {
    for (const servers of [
      ['https://example.com'],
      ['\\\\FS01\\Projects\\folder'],
      ['\\\\FS01\\Projects', '\\\\fs01\\projects'],
    ]) {
      await expect(service.putFileServers(servers)).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
      });
    }
    expect(repo.put).not.toHaveBeenCalled();
  });

  it('публикует PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED в транзакции при сохранении (W14-18)', async () => {
    const fakeTx = { marker: 'tx' };
    const txRunner = { run: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeTx)) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const transactionalService = new PortalSettingsService(
      repo as never,
      txRunner as never,
      eventBus as never,
    );
    repo.put.mockResolvedValue({
      value: { servers: ['\\\\FS01\\Projects'] },
      updatedAt: new Date('2026-12-22T10:00:00.000Z'),
    });

    await transactionalService.putFileServers(['\\\\FS01\\Projects'], 'admin-1');

    expect(repo.put).toHaveBeenCalledWith(
      'desktop.fileServers',
      { servers: ['\\\\FS01\\Projects'] },
      fakeTx,
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      fakeTx,
      PORTAL_SETTINGS_EVENTS.FILE_SERVERS_UPDATED,
      { count: 1 },
      {
        actorId: 'admin-1',
        aggregateType: 'portal_settings',
      },
    );
  });
});
