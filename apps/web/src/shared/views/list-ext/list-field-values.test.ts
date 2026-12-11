import { afterEach, describe, expect, it } from 'vitest';
import type {
  AuthUser,
  CustomFieldDefinition,
  FolderListItem,
  LetterListItem,
  RegistryRow,
  TaskListItem,
} from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import {
  folderRowValue,
  letterRowValue,
  registryRowValue,
  taskRowValue,
} from './list-field-values.js';

const CF_DATE_ID = '33333333-3333-4333-8333-333333333333';
const CF_NUM_ID = '22222222-2222-4222-8222-222222222222';
const CF_DATETIME_ID = '44444444-4444-4444-8444-444444444444';
const CF_TEXT_ID = '55555555-5555-4555-8555-555555555555';
const IND_DEADLINE_ID = '66666666-6666-4666-8666-666666666666';
const IND_TEXT_ID = '77777777-7777-4777-8777-777777777777';

/** Определения атрибутов для проверки моментных и текстовых `cf.<uuid>`. */
const cfDefs = [
  { id: CF_DATE_ID, type: 'date' },
  { id: CF_NUM_ID, type: 'number' },
  { id: CF_DATETIME_ID, type: 'datetime' },
  { id: CF_TEXT_ID, type: 'text' },
] as unknown as CustomFieldDefinition[];

const task = {
  number: 7,
  title: 'КЖ 1.1',
  stage: { id: 'stage-1' },
  deadline: '2026-10-20T10:00:00.000Z',
  assignee: { id: 'user-1' },
  type: { id: 'type-1' },
  project: { id: 'project-1' },
  nodeId: 'node-1',
  decidedBy: { id: 'user-2' },
  decidedAt: '2026-10-21T09:00:00.000Z',
  customFields: {
    [CF_DATE_ID]: '2026-10-01',
    [CF_NUM_ID]: 42,
    [CF_DATETIME_ID]: '2026-10-25T21:30:00.000Z',
    [CF_TEXT_ID]: '2026-10-25T21:30:00.000Z',
  },
} as unknown as TaskListItem;

afterEach(() => {
  useAuthStore.setState({ user: null });
});

describe('taskRowValue — сырые ключи групп задач (#435, #1337)', () => {
  it('системные поля — теми же значениями, что и серверные выражения', () => {
    expect(taskRowValue(task, 'number')).toBe(7);
    expect(taskRowValue(task, 'title')).toBe('КЖ 1.1');
    expect(taskRowValue(task, 'stage')).toBe('stage-1');
    expect(taskRowValue(task, 'assignee')).toBe('user-1');
    expect(taskRowValue(task, 'project')).toBe('project-1');
    expect(taskRowValue(task, 'decidedBy')).toBe('user-2');
    expect(taskRowValue(task, 'folder')).toBe('node-1');
    // «Моментные» поля — день компании (#1337): 10:00Z = 13:00 по Минску.
    expect(taskRowValue(task, 'deadline')).toBe('2026-10-20');
    expect(taskRowValue(task, 'decidedAt')).toBe('2026-10-21');
  });

  it('deadline и decidedAt через полночь, null и невалидная строка', () => {
    const crossing = {
      ...task,
      deadline: '2026-10-25T21:30:00.000Z',
      decidedAt: '2026-10-25T22:00:00.000Z',
    } as unknown as TaskListItem;
    expect(taskRowValue(crossing, 'deadline')).toBe('2026-10-26');
    expect(taskRowValue(crossing, 'decidedAt')).toBe('2026-10-26');

    const empty = { ...task, deadline: null, decidedAt: 'not-a-date' } as unknown as TaskListItem;
    expect(taskRowValue(empty, 'deadline')).toBeNull();
    expect(taskRowValue(empty, 'decidedAt')).toBeNull();
  });

  it('учитывает кастомную companyTimezone из auth-стора', () => {
    useAuthStore.setState({
      user: { id: 'u1', companyTimezone: 'America/New_York' } as AuthUser,
    });
    const nightNy = {
      ...task,
      deadline: '2026-10-25T02:30:00.000Z',
    } as unknown as TaskListItem;
    // 02:30 UTC в Нью-Йорке (UTC-4 летом/осенью до ноября) — ещё 24 октября.
    expect(taskRowValue(nightNy, 'deadline')).toBe('2026-10-24');
  });

  it('пустые ссылки — null (группа «без значения»)', () => {
    const bare = { ...task, assignee: null, project: null } as unknown as TaskListItem;
    expect(taskRowValue(bare, 'assignee')).toBeNull();
    expect(taskRowValue(bare, 'project')).toBeNull();
  });

  it('атрибуты: datetime → день компании, обычный text не искажается, мусор в datetime → null', () => {
    expect(taskRowValue(task, `cf.${CF_DATE_ID}`, cfDefs)).toBe('2026-10-01');
    expect(taskRowValue(task, `cf.${CF_NUM_ID}`, cfDefs)).toBe(42);
    expect(taskRowValue(task, `cf.${CF_DATETIME_ID}`, cfDefs)).toBe('2026-10-26');
    expect(taskRowValue(task, `cf.${CF_TEXT_ID}`, cfDefs)).toBe('2026-10-25T21:30:00.000Z');
    // Поддержка Map определений и безопасный null при невалидном datetime.
    const defMap = new Map(cfDefs.map((d) => [d.id, d]));
    const broken = {
      ...task,
      customFields: { [CF_DATETIME_ID]: 'invalid-datetime' },
    } as unknown as TaskListItem;
    expect(taskRowValue(broken, `cf.${CF_DATETIME_ID}`, defMap)).toBeNull();
    expect(taskRowValue(task, 'cf.99999999-9999-4999-8999-999999999999', cfDefs)).toBeNull();
  });
});

describe('letterRowValue — сырые ключи групп писем', () => {
  const letter = {
    regNumber: 'Вх-2026/118',
    counterparty: { id: 'cp-1' },
    theirDate: '2026-10-05',
    addressee: { id: 'user-3' },
    typeId: 'type-letter-1',
    project: { id: 'project-1' },
    stage: { id: 'stage-l-1' },
  } as unknown as LetterListItem;

  it('колонки контракта соответствуют полям DTO, sentAt через полночь и фолбэк theirDate', () => {
    expect(letterRowValue(letter, 'regNumber')).toBe('Вх-2026/118');
    expect(letterRowValue(letter, 'correspondent')).toBe('cp-1');
    // sentAt нет в фикстуре — ключ падает на theirDate (день-строка без времени).
    expect(letterRowValue(letter, 'sentAt')).toBe('2026-10-05');
    expect(letterRowValue(letter, 'assignee')).toBe('user-3');
    expect(letterRowValue(letter, 'type')).toBe('type-letter-1');
    expect(letterRowValue(letter, 'stage')).toBe('stage-l-1');

    const sentNight = {
      ...letter,
      sentAt: '2026-10-25T21:30:00.000Z',
    } as unknown as LetterListItem;
    expect(letterRowValue(sentNight, 'sentAt')).toBe('2026-10-26');

    const noDates = { ...letter, sentAt: null, theirDate: undefined } as unknown as LetterListItem;
    expect(letterRowValue(noDates, 'sentAt')).toBeNull();
  });

  it('системные даты письма — ключами групп: дата без UTC-сдвига, sentAt — день компании', () => {
    const dated = {
      ...letter,
      regDate: '2026-10-05',
      responseDeadline: '2026-10-20',
      sentAt: '2026-10-25T21:30:00.000Z',
    } as unknown as LetterListItem;
    expect(letterRowValue(dated, 'regDate')).toBe('2026-10-05');
    expect(letterRowValue(dated, 'deadline')).toBe('2026-10-20');
    expect(letterRowValue(dated, 'sentAt')).toBe('2026-10-26');
  });

  it('пустые системные даты письма — null (группа «Без значения»)', () => {
    const empty = {
      ...letter,
      regDate: null,
      responseDeadline: null,
      sentAt: null,
      theirDate: null,
    } as unknown as LetterListItem;
    expect(letterRowValue(empty, 'regDate')).toBeNull();
    expect(letterRowValue(empty, 'deadline')).toBeNull();
    expect(letterRowValue(empty, 'sentAt')).toBeNull();
  });
});

describe('folderRowValue и registryRowValue — день компании (#1337)', () => {
  const folder = {
    name: 'КЖ-02',
    kindId: 'kind-1',
    createdAt: '2026-09-01T08:00:00.000Z',
    indicatorValues: {
      [IND_DEADLINE_ID]: { v: '2026-10-25T21:30:00.000Z' },
      [IND_TEXT_ID]: { v: '2026-10-25T21:30:00.000Z' },
    },
  } as unknown as FolderListItem;

  it('системные поля папки и createdAt через полночь', () => {
    expect(folderRowValue(folder, 'name')).toBe('КЖ-02');
    expect(folderRowValue(folder, 'kind')).toBe('kind-1');
    expect(folderRowValue(folder, 'createdAt')).toBe('2026-09-01');
    // В UTC это ещё 24.10; в поясе компании (Europe/Minsk по умолчанию) — 25.10.
    const crossing = { createdAt: '2026-10-24T21:30:00.000Z' } as unknown as FolderListItem;
    expect(folderRowValue(crossing, 'createdAt')).toBe('2026-10-25');
  });

  it('показатель ind.<uuid> с ISO-моментом переводится в день компании, метаданные уважают text', () => {
    expect(folderRowValue(folder, `ind.${IND_DEADLINE_ID}`)).toBe('2026-10-26');
    const indicatorDefs = new Map([
      [IND_DEADLINE_ID, { valueKind: 'datetime' }],
      [IND_TEXT_ID, { valueKind: 'text' }],
    ]);
    expect(folderRowValue(folder, `ind.${IND_DEADLINE_ID}`, cfDefs, indicatorDefs)).toBe(
      '2026-10-26',
    );
    expect(folderRowValue(folder, `ind.${IND_TEXT_ID}`, cfDefs, indicatorDefs)).toBe(
      '2026-10-25T21:30:00.000Z',
    );
  });

  it('registryRowValue переводит cf.<uuid> типа datetime в день компании', () => {
    const row = {
      createdAt: '2026-10-25T21:30:00.000Z',
      createdBy: { id: 'u-1' },
      projectId: null,
      nodeId: null,
      taskId: null,
      customFields: { [CF_DATETIME_ID]: '2026-10-25T21:30:00.000Z' },
    } as unknown as RegistryRow;
    expect(registryRowValue(row, 'createdAt', cfDefs)).toBe('2026-10-26');
    expect(registryRowValue(row, `cf.${CF_DATETIME_ID}`, cfDefs)).toBe('2026-10-26');
  });
});
