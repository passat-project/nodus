import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ABSENCE_EVENTS, DEFAULT_ABSENCE_SETTINGS, ErrorCode, Permission } from '@nodus/contracts';

import { ABSENCE_SETTINGS_KEY, AbsencesSettingsService } from './absences-settings.service.js';

const HR = '00000000-0000-4000-8000-000000000001';
const APPROVER = '00000000-0000-4000-8000-000000000002';
const EMPLOYEE = '00000000-0000-4000-8000-000000000003';

const user = (id: string, permissions: string[]) => ({
  id,
  email: `${id}@example.test`,
  displayName: id,
  permissions,
});

describe('AbsencesSettingsService (#1485)', () => {
  const store = { get: vi.fn(), put: vi.fn() };
  const fakeTx = { $executeRaw: vi.fn().mockResolvedValue(0) };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx)) };
  const eventBus = { emit: vi.fn() };
  let service: AbsencesSettingsService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AbsencesSettingsService(store as never, txRunner as never, eventBus as never);
  });

  it('get без записи в portal_settings возвращает стартовые умолчания ТК РБ', async () => {
    store.get.mockResolvedValue(null);
    const result = await service.get();
    expect(store.get).toHaveBeenCalledWith(ABSENCE_SETTINGS_KEY, undefined);
    expect(result).toEqual({ ...DEFAULT_ABSENCE_SETTINGS, updatedAt: null });
  });

  it('get толерантно мержит частично сохранённое значение с умолчаниями', async () => {
    const updatedAt = new Date('2026-12-01T10:00:00.000Z');
    store.get.mockResolvedValue({
      value: {
        rules: { vacation: { reminderDays: 30, urgentWorkdays: 5 }, sick: 'broken' },
        notifyEmployee: false,
      },
      updatedAt,
    });
    const result = await service.get();
    expect(result.rules.vacation).toEqual({ reminderDays: 30, urgentWorkdays: 5 });
    expect(result.rules.sick).toEqual(DEFAULT_ABSENCE_SETTINGS.rules.sick);
    expect(result.notifyEmployee).toBe(false);
    expect(result.updatedAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('update без прав absence.manage / absence.approve отклонён 403 FORBIDDEN', async () => {
    await expect(
      service.update({ notifyEmployee: false }, user(EMPLOYEE, [Permission.DIRECTORY_READ])),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    expect(store.put).not.toHaveBeenCalled();
  });

  it('update с правом absence.approve частично обновляет правила, сохраняет и эмитит SETTINGS_UPDATED', async () => {
    const savedAt = new Date('2026-12-10T12:00:00.000Z');
    store.get.mockResolvedValue(null);
    store.put.mockResolvedValue({ value: {}, updatedAt: savedAt });

    const result = await service.update(
      { rules: { sick: { reminderDays: 14, urgentWorkdays: 2 } }, notifyEmployee: false },
      user(APPROVER, [Permission.ABSENCE_APPROVE]),
    );

    expect(store.put).toHaveBeenCalledWith(
      ABSENCE_SETTINGS_KEY,
      {
        rules: {
          ...DEFAULT_ABSENCE_SETTINGS.rules,
          sick: { reminderDays: 14, urgentWorkdays: 2 },
        },
        notifyEmployee: false,
      },
      fakeTx,
    );
    expect(fakeTx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      fakeTx,
      ABSENCE_EVENTS.SETTINGS_UPDATED,
      { updatedAt: '2026-12-10T12:00:00.000Z' },
      {
        actorId: APPROVER,
        aggregateType: 'absence_settings',
      },
    );
    expect(result.rules.sick).toEqual({ reminderDays: 14, urgentWorkdays: 2 });
    expect(result.rules.vacation).toEqual(DEFAULT_ABSENCE_SETTINGS.rules.vacation);
    expect(result.notifyEmployee).toBe(false);
    expect(result.updatedAt).toBe('2026-12-10T12:00:00.000Z');
  });

  it('update разрешён и кадровику с absence.manage', async () => {
    const savedAt = new Date('2026-12-10T12:00:00.000Z');
    store.get.mockResolvedValue(null);
    store.put.mockResolvedValue({ value: {}, updatedAt: savedAt });

    const result = await service.update(
      { notifyEmployee: true },
      user(HR, [Permission.ABSENCE_MANAGE]),
    );
    expect(result.notifyEmployee).toBe(true);
    expect(store.put).toHaveBeenCalledTimes(1);
  });
});
