import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import {
  AbsenceAccessService,
  canEditAbsence,
  canManageAbsencesOf,
  canSeeAbsenceDetails,
  type AbsenceScope,
} from './absence-access.service.js';

const ME = 'me';
const OTHER = 'other';

const actor = (permissions: string[]) => ({
  id: ME,
  email: 'me@example.test',
  displayName: 'Тест Тест',
  permissions,
});

const scope = (patch: Partial<AbsenceScope> = {}): AbsenceScope => ({
  actorId: ME,
  all: false,
  subordinateIds: new Set(),
  ...patch,
});

describe('AbsenceAccessService.scopeOf (#1097)', () => {
  it('отдел кадров ведёт всех — подчинённых не запрашиваем', async () => {
    const org = { subordinateIds: vi.fn() };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.ABSENCE_MANAGE]));
    expect(result.all).toBe(true);
    expect(org.subordinateIds).not.toHaveBeenCalled();
  });

  it('руководитель ведёт подчинённых по оргструктуре', async () => {
    const org = { subordinateIds: vi.fn().mockResolvedValue([OTHER]) };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.ABSENCE_MANAGE_SUBORDINATES]));
    expect(result.all).toBe(false);
    expect([...result.subordinateIds]).toEqual([OTHER]);
    expect(org.subordinateIds).toHaveBeenCalledWith(ME);
  });

  it('без прав — только своё', async () => {
    const org = { subordinateIds: vi.fn() };
    const service = new AbsenceAccessService(org as never);
    const result = await service.scopeOf(actor([Permission.DIRECTORY_READ]));
    expect(result).toEqual({ actorId: ME, all: false, subordinateIds: new Set() });
    expect(org.subordinateIds).not.toHaveBeenCalled();
  });
});

describe('правила доступа к записи', () => {
  it('ведущий правит записи своих людей, но не чужих', () => {
    const lead = scope({ subordinateIds: new Set([OTHER]) });
    expect(canManageAbsencesOf(lead, OTHER)).toBe(true);
    expect(canManageAbsencesOf(lead, 'stranger')).toBe(false);
    expect(canManageAbsencesOf(scope({ all: true }), 'stranger')).toBe(true);
    // Руководитель себе не начальник: своё — на общих основаниях.
    expect(canManageAbsencesOf(lead, ME)).toBe(false);
  });

  it('сотрудник правит только своё отсутствие, которое внёс сам', () => {
    const mine = { userId: ME, type: 'vacation', createdById: ME } as const;
    expect(canEditAbsence(scope(), mine)).toBe(true);
    // Запись о нём внесли кадры — менять её он не может (боль Битрикса наоборот).
    expect(canEditAbsence(scope(), { ...mine, createdById: OTHER })).toBe(false);
    expect(canEditAbsence(scope(), { ...mine, createdById: null })).toBe(false);
    // Чужая запись, даже внесённая им, без права — нет.
    expect(canEditAbsence(scope(), { ...mine, userId: OTHER })).toBe(false);
  });

  it('прогул сотрудник не правит, кадры — правят', () => {
    const truancy = { userId: ME, type: 'absenteeism', createdById: ME } as const;
    expect(canEditAbsence(scope(), truancy)).toBe(false);
    expect(canEditAbsence(scope({ all: true }), truancy)).toBe(true);
  });

  it('подробности видят сам сотрудник и ведущие его отсутствия', () => {
    expect(canSeeAbsenceDetails(scope(), ME)).toBe(true);
    expect(canSeeAbsenceDetails(scope(), OTHER)).toBe(false);
    expect(canSeeAbsenceDetails(scope({ subordinateIds: new Set([OTHER]) }), OTHER)).toBe(true);
  });
});
