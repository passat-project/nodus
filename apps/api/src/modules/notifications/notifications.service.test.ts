import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { NotificationsService } from './notifications.service.js';

const USER = '33333333-3333-3333-3333-333333333333';
const CONV = '11111111-1111-1111-1111-111111111111';
const NOTIF_ID = '66666666-6666-6666-6666-666666666666';
const TX = 'tx-handle';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: NOTIF_ID,
    seq: 1n,
    user_id: USER,
    priority: 'high',
    kind: 'chat.direct_message',
    source_type: 'conversation',
    source_id: CONV,
    source_seq: 5n,
    actor_id: '22222222-2222-2222-2222-222222222222',
    preview: 'текст',
    urgent_text: null,
    conversation_id: CONV,
    conversation_title: null,
    message_id: '44444444-4444-4444-4444-444444444444',
    thread_root_id: null,
    created_at: new Date(),
    read_at: null,
    ack_at: null,
    repeats_stopped_at: null,
    ...overrides,
  };
}

describe('NotificationsService.readOne', () => {
  const repo = {
    readOne: vi.fn(),
    toDtos: vi.fn(),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  const service = new NotificationsService(
    repo as never,
    txRunner as never,
    eventBus as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    repo.toDtos.mockImplementation(async (rows: unknown[]) => rows.map(() => ({ id: NOTIF_ID })));
  });

  it('переход в read эмитит notification.read (синк бейджа других устройств, D2)', async () => {
    repo.readOne.mockResolvedValue({ row: row({ read_at: new Date() }), changed: true });
    await service.readOne(USER, NOTIF_ID);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: USER, sourceId: CONV, notificationIds: [NOTIF_ID] }),
      expect.objectContaining({ aggregateType: 'notification' }),
    );
  });

  it('повторное чтение прочитанного (changed=false) — без эмитов', async () => {
    repo.readOne.mockResolvedValue({ row: row({ read_at: new Date() }), changed: false });
    await service.readOne(USER, NOTIF_ID);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });

  it('чужое/несуществующее — NOT_FOUND', async () => {
    repo.readOne.mockResolvedValue(null);
    await expect(service.readOne(USER, NOTIF_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('NotificationsService.markReadBySource (#770)', () => {
  const repo = {
    markReadBySource: vi.fn(),
    stopRepeats: vi.fn(),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const eventBus = { emit: vi.fn() };
  const service = new NotificationsService(
    repo as never,
    txRunner as never,
    eventBus as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    repo.markReadBySource.mockResolvedValue(3);
  });

  it('повторы гасятся до watermark-а: stopRepeats получает upToSeq и threadRootId', async () => {
    // Тест падает, если из сервиса убрать upToSeq или threadRootId.
    await service.markReadBySource(USER, CONV, 41, null);
    expect(repo.markReadBySource).toHaveBeenCalledWith(USER, CONV, 41, TX, null);
    expect(repo.stopRepeats).toHaveBeenCalledWith(
      USER,
      { conversationId: CONV, upToSeq: 41, threadRootId: null },
      TX,
    );
  });

  it('read > 0 — notification.read по источнику (бейдж другой вкладки)', async () => {
    await service.markReadBySource(USER, CONV, 41);
    expect(eventBus.emit).toHaveBeenCalledWith(
      TX,
      NOTIFICATION_EVENTS.READ,
      expect.objectContaining({ userId: USER, sourceId: CONV, notificationIds: null }),
      expect.objectContaining({ aggregateType: 'notification' }),
    );
  });

  it('нечего гасить (0) — без эмита', async () => {
    repo.markReadBySource.mockResolvedValue(0);
    await service.markReadBySource(USER, CONV, 5);
    expect(eventBus.emit).not.toHaveBeenCalled();
  });
});

describe('NotificationsService.shouldDeliver: DND (#1142)', () => {
  const CACHE_USER = '77777777-7777-7777-7777-777777777777';
  const repo = {
    readSettings: vi.fn(),
    upsertSettings: vi.fn(),
  };
  const txRunner = { run: vi.fn((cb: (tx: string) => unknown) => cb(TX)) };
  const service = new NotificationsService(
    repo as never,
    txRunner as never,
    { emit: vi.fn() } as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('при отсутствии записи в БД по умолчанию возвращает включённый DND 22:00–08:00, категории и звук (#1578, #2017, #2021)', async () => {
    repo.readSettings.mockResolvedValueOnce(null);
    await expect(service.settings(USER)).resolves.toEqual({
      dndEnabled: true,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: {
        direct: { bell: false, push: true },
        mentions: { bell: true, push: true },
        groups: { bell: false, push: true },
        entity_chats: { bell: true, push: true },
        tasks: { bell: true, push: true },
        work_other: { bell: true, push: true },
      },
      soundEnabled: true,
      soundPreset: 'nodus',
      customSound: null,
    });
  });

  it('активная пауза фокуса и выключенный push категории гасят доставку, но urgent пробивает всё (#2021)', async () => {
    const FOCUS_USER = '88888888-8888-8888-8888-888888888899';
    const now = new Date('2026-12-29T10:00:00.000Z');
    repo.readSettings.mockResolvedValueOnce({
      dndEnabled: false,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: '2026-12-29T11:00:00.000Z',
      categories: {
        direct: { bell: false, push: true },
        mentions: { bell: true, push: true },
        groups: { bell: false, push: false },
        entity_chats: { bell: true, push: true },
        tasks: { bell: true, push: false },
        work_other: { bell: true, push: true },
      },
      soundEnabled: true,
      soundPreset: 'nodus',
    });

    // Во время паузы — не-срочные подавляются, urgent пробивает
    await expect(
      service.shouldDeliver(FOCUS_USER, 'high', now, { kind: 'chat.direct_message' }),
    ).resolves.toBe(false);
    await expect(
      service.shouldDeliver(FOCUS_USER, 'urgent', now, { kind: 'urgent.message' }),
    ).resolves.toBe(true);

    // После окончания паузы — tasks (push: false) подавляется, direct (push: true) проходит
    const afterPause = new Date('2026-12-29T12:00:00.000Z');
    await expect(
      service.shouldDeliver(FOCUS_USER, 'medium', afterPause, {
        kind: 'action.deadline',
        sourceType: 'task',
      }),
    ).resolves.toBe(false);
    await expect(
      service.shouldDeliver(FOCUS_USER, 'high', afterPause, { kind: 'chat.direct_message' }),
    ).resolves.toBe(true);
  });

  it('срочное пробивает DND без чтения настроек', async () => {
    await expect(service.shouldDeliver(USER, 'urgent')).resolves.toBe(true);
    expect(repo.readSettings).not.toHaveBeenCalled();
  });

  it('включённое окно «весь день» гасит не-срочное', async () => {
    repo.readSettings.mockResolvedValue({
      dndEnabled: true,
      dndStart: '00:00',
      dndEnd: '23:59',
    });
    await expect(service.shouldDeliver(USER, 'high')).resolves.toBe(false);
    await expect(service.shouldDeliver(USER, 'medium')).resolves.toBe(false);
  });

  it('настройки кэшируются, PATCH инвалидирует кэш', async () => {
    repo.readSettings.mockResolvedValue({ dndEnabled: false, dndStart: '22:00', dndEnd: '08:00' });
    repo.upsertSettings.mockResolvedValue({
      dndEnabled: true,
      dndStart: '00:00',
      dndEnd: '23:59',
    });

    await expect(service.shouldDeliver(CACHE_USER, 'high')).resolves.toBe(true);
    await service.shouldDeliver(CACHE_USER, 'high');
    expect(repo.readSettings).toHaveBeenCalledTimes(1);

    await service.updateSettings(CACHE_USER, { dndEnabled: true });
    repo.readSettings.mockResolvedValue({ dndEnabled: true, dndStart: '00:00', dndEnd: '23:59' });

    await expect(service.shouldDeliver(CACHE_USER, 'high')).resolves.toBe(false);
    expect(repo.readSettings).toHaveBeenCalledTimes(2);
  });

  it('#1278: shouldDeliverBatch грузит кэш-промахи одним readSettingsBatch и пробивает DND для urgent', async () => {
    const U1 = '88888888-8888-8888-8888-888888888881';
    const U2 = '88888888-8888-8888-8888-888888888882';
    const U3 = '88888888-8888-8888-8888-888888888883';
    const batchRepo = {
      ...repo,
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

    // Дневное время (15:00 Минск): U2 с дефолтным ночным DND 22:00–08:00 должен получить уведомление.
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

    // Повторный вызов по тем же пользователям — 100% из кэша, 0 запросов в БД.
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

  it('#1278: shouldDeliverBatch сохраняет DND кэш-хитов при конкурентном updateSettings и переполнении кэша', async () => {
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

    // Прогреваем кэш для HIT_DND с включённым DND.
    await expect(batchSvc.shouldDeliver(HIT_DND, 'high')).resolves.toBe(false);

    // Во время `await readSettingsBatch` происходит конкурентный PATCH (удаляет HIT_DND из кэша).
    batchRepo.readSettingsBatch.mockImplementationOnce(async () => {
      await batchSvc.updateSettings(HIT_DND, { dndEnabled: true });
      return new Map();
    });
    const flags = await batchSvc.shouldDeliverBatch(
      [
        { userId: HIT_DND, priority: 'high' },
        { userId: MISS_U, priority: 'high' },
      ],
      new Date('2026-12-01T12:00:00Z'),
    );
    // HIT_DND НЕ потерял DND (не скатился в DEFAULT_SETTINGS) даже после очистки записи кэша.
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

    // Запускаем чтение старых настроек (зависает на await).
    const staleCall = raceSvc.shouldDeliver(RACE_USER, 'high', new Date('2026-12-01T12:00:00Z'));
    // Пока чтение в полёте, приходит updateSettings (upsert + emitRead в одной tx).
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

    // Старое чтение завершается ПОСЛЕ updateSettings — оно не должно отравить settingsCache!
    resolveStaleRead({ dndEnabled: false, dndStart: '22:00', dndEnd: '08:00', pauseUntil: null });
    await staleCall;

    // Следующий вызов должен перечитать свежие настройки из БД (pauseUntil в будущем → false).
    await expect(
      raceSvc.shouldDeliver(RACE_USER, 'high', new Date('2026-12-01T12:00:00Z')),
    ).resolves.toBe(false);
    expect(raceRepo.readSettings).toHaveBeenCalledTimes(2);
  });
});

describe('NotificationsService.actorRef (#1325)', () => {
  it('возвращает подписанный аватар актора для Web Push', async () => {
    const ref = {
      id: 'actor-1',
      displayName: 'Анна Соколова',
      avatarUrl: '/api/v1/files/avatar-1/content?sig=abc',
    };
    const userProfiles = { findRefs: vi.fn(async () => [ref]) };
    const service = new NotificationsService(
      {} as never,
      {} as never,
      {} as never,
      userProfiles as never,
      {} as never,
    );
    await expect(service.actorRef('actor-1')).resolves.toEqual(ref);
    expect(userProfiles.findRefs).toHaveBeenCalledWith(['actor-1'], undefined, {
      avatarTtlSeconds: 86_400,
    });
  });

  it('системное событие без сотрудника — null', async () => {
    const userProfiles = { findRefs: vi.fn(async () => []) };
    const service = new NotificationsService(
      {} as never,
      {} as never,
      {} as never,
      userProfiles as never,
      {} as never,
    );
    await expect(service.actorRef('missing')).resolves.toBeNull();
  });

  it('W2-10-3: list отклоняет курсор за пределами PostgreSQL bigint (400 VALIDATION_FAILED, #1918)', async () => {
    const service = new NotificationsService(
      { list: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.list('actor-1', {
        filter: 'attention',
        limit: 20,
        cursor: '99999999999999999999',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
