import { describe, expect, it } from 'vitest';

import {
  canAddAbsence,
  canApproveAbsence,
  canCreateConfirmedAbsence,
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
  canApprove: false,
  ...patch,
});

describe('правила доступа к отсутствиям (#1097, #1485)', () => {
  it('ведущий ведёт записи своих людей, но не чужих', () => {
    const lead = scope({ subordinateIds: new Set([OTHER]) });
    expect(canManageAbsencesOf(lead, OTHER)).toBe(true);
    expect(canManageAbsencesOf(lead, 'stranger')).toBe(false);
    expect(canManageAbsencesOf(scope({ all: true }), 'stranger')).toBe(true);
    // Руководитель себе не начальник: своё — на общих основаниях.
    expect(canManageAbsencesOf(lead, ME)).toBe(false);
  });

  it('согласование доступно держателю absence.approve в пределах области ведения', () => {
    const hr = scope({ all: true, canApprove: true });
    const admin = scope({ all: true, canApprove: false });
    const leadWithApprove = scope({ subordinateIds: new Set([OTHER]), canApprove: true });
    const approveOnly = scope({ canApprove: true });

    expect(canApproveAbsence(hr, OTHER)).toBe(true);
    expect(canApproveAbsence(hr, ME)).toBe(true);
    expect(canApproveAbsence(admin, OTHER)).toBe(false);
    expect(canApproveAbsence(leadWithApprove, OTHER)).toBe(true);
    expect(canApproveAbsence(leadWithApprove, ME)).toBe(false);
    expect(canApproveAbsence(approveOnly, OTHER)).toBe(false);
  });

  it('оформление сразу в confirmed: кадровик, админ и руководитель с approve для подчинённых (В2)', () => {
    const hr = scope({ all: true, canApprove: true });
    const admin = scope({ all: true, canApprove: false });
    const lead = scope({ subordinateIds: new Set([OTHER]), canApprove: false });
    const leadWithApprove = scope({ subordinateIds: new Set([OTHER]), canApprove: true });

    expect(canCreateConfirmedAbsence(hr, OTHER)).toBe(true);
    expect(canCreateConfirmedAbsence(admin, OTHER)).toBe(true);
    expect(canCreateConfirmedAbsence(lead, OTHER)).toBe(false);
    expect(canCreateConfirmedAbsence(leadWithApprove, OTHER)).toBe(true);
    expect(canCreateConfirmedAbsence(leadWithApprove, ME)).toBe(false);
    expect(canCreateConfirmedAbsence(scope(), ME)).toBe(false);
  });

  it('добавить: себе — причину для самостоятельного ввода, другим — только ведущий', () => {
    expect(canAddAbsence(scope(), ME, 'vacation')).toBe(true);
    expect(canAddAbsence(scope(), ME, 'absenteeism')).toBe(false);
    expect(canAddAbsence(scope(), OTHER, 'vacation')).toBe(false);
    expect(canAddAbsence(scope({ subordinateIds: new Set([OTHER]) }), OTHER, 'absenteeism')).toBe(
      false,
    );
    expect(canAddAbsence(scope({ all: true }), OTHER, 'absenteeism')).toBe(true);
  });

  it('сотрудник правит только свою запланированную запись; оформленная и отклонённая — read-only', () => {
    const minePlanned = {
      userId: ME,
      type: 'vacation',
      status: 'planned',
      createdById: ME,
    } as const;
    expect(canEditAbsence(scope(), minePlanned)).toBe(true);
    // Оформленная запись для сотрудника read-only, даже если он автор.
    expect(canEditAbsence(scope(), { ...minePlanned, status: 'confirmed' })).toBe(false);
    // Отклонённая запись неизменяема для всех (включая кадровика и админа).
    expect(
      canEditAbsence(scope({ all: true, canApprove: true }), {
        ...minePlanned,
        status: 'rejected',
      }),
    ).toBe(false);
    // Руководитель без approve не правит уже оформленный отпуск подчинённого.
    const lead = scope({ subordinateIds: new Set([OTHER]) });
    expect(
      canEditAbsence(lead, {
        userId: OTHER,
        type: 'vacation',
        status: 'confirmed',
        createdById: OTHER,
      }),
    ).toBe(false);
    expect(
      canEditAbsence(lead, {
        userId: OTHER,
        type: 'vacation',
        status: 'planned',
        createdById: OTHER,
      }),
    ).toBe(true);
    // Админ и кадровик правят оформленную запись.
    expect(
      canEditAbsence(scope({ all: true }), {
        userId: OTHER,
        type: 'vacation',
        status: 'confirmed',
        createdById: OTHER,
      }),
    ).toBe(true);
    // Запись о нём внесли кадры — менять её он не может даже в planned.
    expect(canEditAbsence(scope(), { ...minePlanned, createdById: OTHER })).toBe(false);
    expect(canEditAbsence(scope(), { ...minePlanned, createdById: null })).toBe(false);
    // Чужая запись без права — нет.
    expect(canEditAbsence(scope(), { ...minePlanned, userId: OTHER })).toBe(false);
  });

  it('прогул сотрудник и руководитель не правят, кадры/админ — правят', () => {
    const truancy = {
      userId: ME,
      type: 'absenteeism',
      status: 'confirmed',
      createdById: ME,
    } as const;
    expect(canEditAbsence(scope(), truancy)).toBe(false);
    expect(canEditAbsence(scope({ all: true }), truancy)).toBe(true);
    expect(canEditAbsence(scope({ subordinateIds: new Set([ME]) }), truancy)).toBe(false);
  });

  it('подробности видят сам сотрудник и ведущие его отсутствия', () => {
    expect(canSeeAbsenceDetails(scope(), ME)).toBe(true);
    expect(canSeeAbsenceDetails(scope(), OTHER)).toBe(false);
    expect(canSeeAbsenceDetails(scope({ subordinateIds: new Set([OTHER]) }), OTHER)).toBe(true);
  });
});
