import { describe, expect, it } from 'vitest';

import type { AbsenceScope } from './absence-access.service.js';
import { absenceRefIds, toAbsenceDto } from './absence-dto.mapper.js';
import type { AbsenceRecord } from './absences.repository.js';

const ME = 'me';
const OWNER = 'owner';
const SUB = 'substitute';
const HR = 'hr';

const record = (patch: Partial<AbsenceRecord> = {}): AbsenceRecord => ({
  id: 'a1',
  userId: OWNER,
  type: 'absenteeism',
  status: 'confirmed',
  startDate: '2026-12-10',
  endDate: '2026-12-11',
  startTime: null,
  endTime: null,
  comment: 'не вышел на работу',
  substituteId: SUB,
  createdById: HR,
  decisionComment: null,
  decidedById: null,
  decidedAt: null,
  employeeSeenAt: null,
  employeeSeenTier: null,
  reminderSentAt: null,
  dueReminderSentAt: null,
  createdAt: new Date('2026-12-10T08:00:00.000Z'),
  updatedAt: new Date('2026-12-10T09:00:00.000Z'),
  ...patch,
});

const refs = new Map(
  [SUB, HR].map((id) => [id, { id, displayName: `Имя ${id}`, avatarUrl: null }] as const),
);

const scope = (patch: Partial<AbsenceScope> = {}): AbsenceScope => ({
  actorId: ME,
  all: false,
  subordinateIds: new Set(),
  ...patch,
});

describe('toAbsenceDto (#1097)', () => {
  it('постороннему: прогул читается как «Другое», комментария и автора нет', () => {
    const dto = toAbsenceDto(record(), scope(), refs);
    expect(dto).toMatchObject({
      type: 'other',
      comment: null,
      createdBy: null,
      canEdit: false,
      startDate: '2026-12-10',
      endDate: '2026-12-11',
      createdAt: '2026-12-10T08:00:00.000Z',
    });
    // Заместитель — не тайна: его показывают подсказки по всему порталу.
    expect(dto.substitute?.id).toBe(SUB);
  });

  it('отделу кадров: причина без маски, комментарий, автор и право правки', () => {
    const dto = toAbsenceDto(record(), scope({ all: true }), refs);
    expect(dto).toMatchObject({
      type: 'absenteeism',
      comment: 'не вышел на работу',
      canEdit: true,
    });
    expect(dto.createdBy?.id).toBe(HR);
  });

  it('самому сотруднику: подробности видны, но запись кадров он не правит', () => {
    const dto = toAbsenceDto(record(), scope({ actorId: OWNER }), refs);
    expect(dto.type).toBe('absenteeism');
    expect(dto.comment).toBe('не вышел на работу');
    expect(dto.canEdit).toBe(false);
  });

  it('удалённый из справочника заместитель не роняет DTO', () => {
    const dto = toAbsenceDto(record({ substituteId: 'gone' }), scope({ all: true }), refs);
    expect(dto.substitute).toBeNull();
  });
});

describe('absenceRefIds', () => {
  it('собирает заместителей и авторов без повторов', () => {
    const ids = absenceRefIds([
      record(),
      record({ id: 'a2', substituteId: null, createdById: HR }),
    ]);
    expect(ids.sort()).toEqual([HR, SUB].sort());
  });
});
