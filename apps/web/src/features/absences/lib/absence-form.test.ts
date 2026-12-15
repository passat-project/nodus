import { describe, expect, it } from 'vitest';
import { ui, type Absence, type AbsenceViewerScope } from '@nodus/contracts';

import {
  DEFAULT_WORK_END,
  DEFAULT_WORK_START,
  absenceFormFromRecord,
  absenceFormIssue,
  allowedAbsenceTypes,
  effectiveVacationAdjust,
  initialAbsenceForm,
  sickVacationOverlap,
  toCreateBody,
  toUpdatePatch,
  withAbsenceTime,
  withEndDate,
  withOpenEnd,
  withStartDate,
  withType,
} from './absence-form.js';

const ME = 'me';
const TODAY = '2026-12-10';

const record = (patch: Partial<Absence> = {}): Absence =>
  ({
    id: 'a1',
    userId: ME,
    type: 'vacation',
    status: 'confirmed',
    startDate: '2026-12-01',
    endDate: '2026-12-14',
    comment: null,
    substitute: null,
    createdBy: null,
    canEdit: true,
    ...patch,
  }) as Absence;

const form = (patch = {}) => ({ ...initialAbsenceForm({ userId: ME }, TODAY), ...patch });

describe('форма отсутствия: начальное состояние и причина (#1097)', () => {
  it('новая запись — отпуск на сегодня; префилл из выделенных дней', () => {
    expect(initialAbsenceForm({}, TODAY)).toMatchObject({
      userId: null,
      type: 'vacation',
      status: 'confirmed',
      startDate: TODAY,
      endDate: TODAY,
      openEnd: false,
    });
    const picked = initialAbsenceForm(
      { userId: ME, startDate: '2026-12-14', endDate: '2026-12-20', status: 'planned' },
      TODAY,
    );
    expect(picked).toMatchObject({
      startDate: '2026-12-14',
      endDate: '2026-12-20',
      status: 'planned',
    });
  });

  it('смена причины приводит форму к допустимому виду', () => {
    const planned = form({ status: 'planned' });
    // Все согласуемые причины поддерживают `planned` (#1485); сбрасывается только `absenteeism`.
    expect(withType(planned, 'business_trip').status).toBe('planned');
    expect(withType(planned, 'absenteeism').status).toBe('confirmed');
    const open = withType(form(), 'sick');
    expect(withType({ ...open, openEnd: true }, 'vacation').openEnd).toBe(false);
  });

  it('причины по правам: себе — без прогула, кадрам — все', () => {
    const self: AbsenceViewerScope = { actorId: ME, all: false, subordinateIds: new Set() };
    expect(allowedAbsenceTypes(self, ME)).not.toContain('absenteeism');
    expect(allowedAbsenceTypes(self, 'other')).toEqual([]);
    expect(allowedAbsenceTypes({ ...self, all: true }, 'other')).toContain('absenteeism');
    expect(allowedAbsenceTypes(self, null)).toEqual([]);
  });
});

describe('absenceFormIssue: отказ виден до отправки', () => {
  it('сотрудник, период, заместитель', () => {
    expect(absenceFormIssue(form({ userId: null }), [], null)).toBe(ui.absences.pickEmployee);
    expect(absenceFormIssue(form({ endDate: '2026-12-01' }), [], null)).toBe(
      ui.absences.errorEndBeforeStart,
    );
    expect(absenceFormIssue(form({ substituteId: ME }), [], null)).toBe(
      ui.absences.errorSubstituteSame,
    );
    expect(absenceFormIssue(form(), [], null)).toBeNull();
  });

  it('второй открытый период того же сотрудника — отказ; правка самого периода — нет', () => {
    const open = withType(form(), 'sick');
    const draft = { ...open, openEnd: true };
    const existing = [record({ id: 'open', type: 'sick', endDate: null })];
    expect(absenceFormIssue(draft, existing, null)).not.toBeNull();
    expect(absenceFormIssue(draft, existing, 'open')).toBeNull();
    expect(
      absenceFormIssue(draft, [record({ id: 'open', userId: 'other', endDate: null })], null),
    ).toBeNull();
  });
});

describe('больничный поверх отпуска (ст. 171 ТК РБ)', () => {
  const sick = (patch = {}) => ({
    ...withType(form(), 'sick'),
    startDate: '2026-12-05',
    endDate: '2026-12-07',
    ...patch,
  });

  it('находит отпуск под больничным и число дней пересечения', () => {
    const overlap = sickVacationOverlap(sick(), [record()], null);
    expect(overlap).toMatchObject({ days: 3, canCut: true });
    expect(overlap?.vacation.id).toBe('a1');
  });

  it('отпуск ещё не начался — «перенести остаток» недоступно; правка и не-больничный — без вопроса', () => {
    const before = sick({ startDate: '2026-11-28', endDate: '2026-12-02' });
    expect(sickVacationOverlap(before, [record()], null)).toMatchObject({ days: 2, canCut: false });
    expect(sickVacationOverlap(sick(), [record()], 'a9')).toBeNull();
    expect(sickVacationOverlap(form(), [record()], null)).toBeNull();
    expect(sickVacationOverlap(sick(), [record({ userId: 'other' })], null)).toBeNull();
  });

  it('по умолчанию — продлить; без даты окончания болезни — не трогать', () => {
    const overlap = sickVacationOverlap(sick(), [record()], null);
    expect(effectiveVacationAdjust(sick(), overlap)).toBe('extend');
    expect(effectiveVacationAdjust(sick({ openEnd: true }), overlap)).toBe('none');
    expect(effectiveVacationAdjust(sick({ vacationAdjust: 'cut' }), overlap)).toBe('cut');
    expect(effectiveVacationAdjust(sick(), null)).toBe('none');
    expect(toCreateBody(sick(), overlap)).toMatchObject({ type: 'sick', vacationAdjust: 'extend' });
    expect(toCreateBody(sick(), null)).not.toHaveProperty('vacationAdjust');
    expect(toCreateBody(sick({ openEnd: true }), overlap)).toMatchObject({ endDate: null });
  });

  it('недоступный вариант заменяется выполнимым', () => {
    const overlap = sickVacationOverlap(sick(), [record()], null);
    // Продление выбрано, а дату окончания болезни убрали — продлевать не на что.
    expect(
      effectiveVacationAdjust(sick({ vacationAdjust: 'extend', openEnd: true }), overlap),
    ).toBe('none');
    // «Перенести остаток» выбрано, а болезнь сдвинули до начала отпуска.
    const before = sick({ startDate: '2026-11-28', endDate: '2026-12-02', vacationAdjust: 'cut' });
    expect(effectiveVacationAdjust(before, sickVacationOverlap(before, [record()], null))).toBe(
      'extend',
    );
    // Кадровый отпуск (`canEdit: false`) сотрудник сдвинуть не может — всегда `'none'`.
    const hrOverlap = sickVacationOverlap(sick(), [record({ canEdit: false })], null);
    expect(hrOverlap?.canAdjust).toBe(false);
    expect(effectiveVacationAdjust(sick(), hrOverlap)).toBe('none');
  });
});

describe('переходы дат и времени частичного дня (#1171)', () => {
  it('смена времени в одном поле подставляет парный дефолт; возврат к 09:00–18:00 очищает время', () => {
    const startChanged = withAbsenceTime(form(), 'start', '15:00');
    expect(startChanged).toMatchObject({ startTime: '15:00', endTime: DEFAULT_WORK_END });
    const bothChanged = withAbsenceTime(startChanged, 'end', '17:00');
    expect(bothChanged).toMatchObject({ startTime: '15:00', endTime: '17:00' });
    expect(absenceFormIssue(bothChanged, [], null)).toBeNull();

    // Возврат к рабочему дню 09:00–18:00 трактуется как весь день (`''`).
    const backStart = withAbsenceTime(bothChanged, 'start', DEFAULT_WORK_START);
    const backAllDay = withAbsenceTime(backStart, 'end', DEFAULT_WORK_END);
    expect(backAllDay).toMatchObject({ startTime: '', endTime: '' });
  });

  it('растяжение периода на 2+ дня или включение openEnd автоматически очищает время', () => {
    const partial = withAbsenceTime(withAbsenceTime(form(), 'start', '15:00'), 'end', '17:00');
    expect(withEndDate(partial, '2026-12-12')).toMatchObject({
      startDate: TODAY,
      endDate: '2026-12-12',
      startTime: '',
      endTime: '',
    });
    expect(withStartDate(partial, '2026-12-08')).toMatchObject({
      startDate: '2026-12-08',
      endDate: TODAY,
      startTime: '',
      endTime: '',
    });
    // Перенос однодневного отсутствия вперёд (endDate подтягивается) сохраняет время.
    expect(withStartDate(partial, '2026-12-15')).toMatchObject({
      startDate: '2026-12-15',
      endDate: '2026-12-15',
      startTime: '15:00',
      endTime: '17:00',
    });
    // Включение openEnd очищает время.
    expect(withOpenEnd(withType(partial, 'sick'), true)).toMatchObject({
      openEnd: true,
      startTime: '',
      endTime: '',
    });
    // В многодневной записи вызов withAbsenceTime игнорируется.
    const multi = withEndDate(form(), '2026-12-15');
    expect(withAbsenceTime(multi, 'start', '10:00')).toEqual(multi);
  });
});

describe('toUpdatePatch: только изменённые поля', () => {
  it('без изменений — запроса нет', () => {
    expect(toUpdatePatch(absenceFormFromRecord(record()), record())).toBeNull();
  });

  it('даты, комментарий и снятие заместителя', () => {
    const original = record({
      comment: 'было',
      substitute: { id: 's1', displayName: 'Зам', avatarUrl: null },
    });
    const edited = {
      ...absenceFormFromRecord(original),
      endDate: '2026-12-20',
      comment: '  ',
      substituteId: null,
    };
    expect(toUpdatePatch(edited, original)).toEqual({
      endDate: '2026-12-20',
      comment: null,
      substituteId: null,
    });
  });

  it('открытый период закрывается датой', () => {
    const original = record({ type: 'sick', endDate: null });
    const closed = { ...absenceFormFromRecord(original), openEnd: false, endDate: '2026-12-09' };
    expect(toUpdatePatch(closed, original)).toEqual({ endDate: '2026-12-09' });
  });
});
