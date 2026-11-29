import { describe, expect, it } from 'vitest';

import {
  canAddAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  canSeeAbsenceDetails,
  type AbsenceViewerScope,
} from './absence-access.js';

const ME = 'me';
const OTHER = 'other';

const scope = (patch: Partial<AbsenceViewerScope> = {}): AbsenceViewerScope => ({
  actorId: ME,
  all: false,
  subordinateIds: new Set(),
  ...patch,
});

describe('правила доступа к отсутствиям (#1097)', () => {
  it('ведущий ведёт записи своих людей, но не чужих', () => {
    const lead = scope({ subordinateIds: new Set([OTHER]) });
    expect(canManageAbsencesOf(lead, OTHER)).toBe(true);
    expect(canManageAbsencesOf(lead, 'stranger')).toBe(false);
    expect(canManageAbsencesOf(scope({ all: true }), 'stranger')).toBe(true);
    // Руководитель себе не начальник: своё — на общих основаниях.
    expect(canManageAbsencesOf(lead, ME)).toBe(false);
  });

  it('добавить: себе — причину для самостоятельного ввода, другим — только ведущий', () => {
    expect(canAddAbsence(scope(), ME, 'vacation')).toBe(true);
    expect(canAddAbsence(scope(), ME, 'absenteeism')).toBe(false);
    expect(canAddAbsence(scope(), OTHER, 'vacation')).toBe(false);
    // Руководитель ведёт отпуска и больничные, но отметку нарушения
    // (прогул) ставит только отдел кадров.
    expect(canAddAbsence(scope({ subordinateIds: new Set([OTHER]) }), OTHER, 'absenteeism')).toBe(
      false,
    );
    expect(canAddAbsence(scope({ all: true }), OTHER, 'absenteeism')).toBe(true);
  });

  it('сотрудник правит только своё отсутствие, которое внёс сам', () => {
    const mine = { userId: ME, type: 'vacation', createdById: ME } as const;
    expect(canEditAbsence(scope(), mine)).toBe(true);
    // Запись о нём внесли кадры — менять её он не может.
    expect(canEditAbsence(scope(), { ...mine, createdById: OTHER })).toBe(false);
    expect(canEditAbsence(scope(), { ...mine, createdById: null })).toBe(false);
    // Чужая запись, даже внесённая им, без права — нет.
    expect(canEditAbsence(scope(), { ...mine, userId: OTHER })).toBe(false);
  });

  it('прогул сотрудник не правит, кадры — правят; руководитель — нет', () => {
    const truancy = { userId: ME, type: 'absenteeism', createdById: ME } as const;
    expect(canEditAbsence(scope(), truancy)).toBe(false);
    expect(canEditAbsence(scope({ all: true }), truancy)).toBe(true);
    // Подчинённый под руководителем: дисциплинарную отметку не снимает и он.
    expect(canEditAbsence(scope({ subordinateIds: new Set([ME]) }), truancy)).toBe(false);
  });

  it('подробности видят сам сотрудник и ведущие его отсутствия', () => {
    expect(canSeeAbsenceDetails(scope(), ME)).toBe(true);
    expect(canSeeAbsenceDetails(scope(), OTHER)).toBe(false);
    expect(canSeeAbsenceDetails(scope({ subordinateIds: new Set([OTHER]) }), OTHER)).toBe(true);
  });
});
