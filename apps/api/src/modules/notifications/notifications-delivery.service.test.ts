import { describe, expect, it, vi } from 'vitest';

import { NotificationsService } from './notifications.service.js';

/** Unit-тесты пакетного гейта доставки, кэша настроек и защиты эпохой от гонок (#1278, #2021). */
describe('NotificationsService: пакетный гейт и защита кэша настроек (#1278, #2021)', () => {
  const txRunner = { run: vi.fn((cb: (tx: unknown) => unknown) => cb({})) };

  it('#1278: shouldDeliverBatch грузит кэш-промахи одним readSettingsBatch и пробивает DND для urgent', async () => {
    const U1 = '88888888-8888-8888-8888-888888888881';
    const U2 = '88888888-8888-8888-8888-888888888882';
    const U3 = '88888888-8888-8888-8888-888888888883';
    const batchRepo = {
      readSettings: vi.fn(),
      readSettingsBatch: vi
        .fn()
        .mockResolvedValue(
          new Map([[U1, { dndEnabled: true, dndStart: '00:00', dndEnd: '23:59' }]]),
        ),
    };
    const batchSvc = new NotificationsService(
      batchRepo as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      {} as never,
      {} as never,
    );

    const daytime = new Date('2026-12-01T12:00:00Z');
    const first = await batchSvc.shouldDeliverBatch(
      [
        { userId: U1, priority: 'low' },
        { userId: U2, priority: 'high' },
        { userId: U3, priority: 'urgent' },
      ],
      daytime,
    );
    expect(first).toEqual([false, true, true]);
    expect(batchRepo.readSettingsBatch).toHaveBeenCalledTimes(1);
    expect(batchRepo.readSettingsBatch).toHaveBeenCalledWith([U1, U2]);

    const second = await batchSvc.shouldDeliverBatch(
      [
        { userId: U1, priority: 'low' },
        { userId: U2, priority: 'low' },
      ],
      daytime,
    );
    expect(second).toEqual([false, true]);
    expect(batchRepo.readSettingsBatch).toHaveBeenCalledTimes(1);
  });

  it('#1278: shouldDeliverBatch сохраняет DND кэш-хитов при конкурентном updateSettings', async () => {
    const HIT_DND = '99999999-9999-9999-9999-999999999901';
    const MISS_U = '99999999-9999-9999-9999-999999999902';
    const dndAllDay = { dndEnabled: true, dndStart: '00:00', dndEnd: '23:59' };
    const batchRepo = {
      readSettings: vi.fn().mockResolvedValue(dndAllDay),
      upsertSettings: vi.fn().mockResolvedValue(dndAllDay),
      readSettingsBatch: vi.fn(),
    };
    const batchSvc = new NotificationsService(
      batchRepo as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      {} as never,
      {} as never,
    );

    // Детерминированное время, чтобы тест не падал в 23:59 по локальной TZ (граница [00:00, 23:59)).
    const midday = new Date('2026-12-01T12:00:00Z');
    await expect(batchSvc.shouldDeliver(HIT_DND, 'high', midday)).resolves.toBe(false);

    batchRepo.readSettingsBatch.mockImplementationOnce(async () => {
      await batchSvc.updateSettings(HIT_DND, { dndEnabled: true });
      return new Map();
    });
    const flags = await batchSvc.shouldDeliverBatch(
      [
        { userId: HIT_DND, priority: 'high' },
        { userId: MISS_U, priority: 'high' },
      ],
      midday,
    );
    expect(flags).toEqual([false, true]);
  });

  it('#2021: updateSettings выполняет upsertSettings и emitRead в одной транзакции и защищает кэш эпохой от гонки', async () => {
    const RACE_USER = '99999999-9999-4000-8000-999999999911';
    const txToken = { txId: 'settings-single-tx' };
    const emit = vi.fn().mockResolvedValue(undefined);
    let resolveStaleRead!: (v: unknown) => void;
    const staleReadPromise = new Promise((res) => {
      resolveStaleRead = res;
    });
    const raceRepo = {
      readSettings: vi
        .fn()
        .mockImplementationOnce(() => staleReadPromise)
        .mockResolvedValue({
          dndEnabled: false,
          dndStart: '22:00',
          dndEnd: '08:00',
          pauseUntil: new Date(Date.now() + 3600_000).toISOString(),
        }),
      upsertSettings: vi.fn().mockResolvedValue({
        dndEnabled: false,
        dndStart: '22:00',
        dndEnd: '08:00',
        pauseUntil: new Date(Date.now() + 3600_000).toISOString(),
      }),
    };
    const singleTxRunner = { run: vi.fn((cb: (tx: unknown) => unknown) => cb(txToken)) };
    const raceSvc = new NotificationsService(
      raceRepo as never,
      singleTxRunner as never,
      { emit } as never,
      {} as never,
      {} as never,
    );

    const staleCall = raceSvc.shouldDeliver(RACE_USER, 'high', new Date('2026-12-01T12:00:00Z'));
    await raceSvc.updateSettings(RACE_USER, { categories: { direct: { bell: true } } });
    expect(singleTxRunner.run).toHaveBeenCalledTimes(1);
    expect(raceRepo.upsertSettings).toHaveBeenCalledWith(
      RACE_USER,
      { categories: { direct: { bell: true } } },
      txToken,
    );
    expect(emit).toHaveBeenCalledWith(
      txToken,
      'notification.read',
      expect.objectContaining({ userId: RACE_USER, sourceId: null }),
      expect.anything(),
    );

    resolveStaleRead({ dndEnabled: false, dndStart: '22:00', dndEnd: '08:00', pauseUntil: null });
    await staleCall;

    await expect(
      raceSvc.shouldDeliver(RACE_USER, 'high', new Date('2026-12-01T12:00:00Z')),
    ).resolves.toBe(false);
    expect(raceRepo.readSettings).toHaveBeenCalledTimes(2);
  });
});
