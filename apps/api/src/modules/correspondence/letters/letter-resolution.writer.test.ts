import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterResolutionWriter } from './letter-resolution.writer.js';
import type { LetterDetailRow } from './letter-row.js';

/**
 * Единый писатель реквизитов резолюции письма (#463): люди — только
 * действующие, адресат не пустеет, проект запирается поручениями; запись и
 * события — только по реальным изменениям, состав наблюдателей — диффом.
 */

const LETTER = '46300000-0000-4000-8000-000000000001';
const TYPE = '46300000-0000-4000-8000-000000000002';
const ACTOR = '46300000-0000-4000-8000-000000000003';
const EXECUTOR = '46300000-0000-4000-8000-000000000004';
const ADDRESSEE = '46300000-0000-4000-8000-000000000005';
const PROJECT = '46300000-0000-4000-8000-000000000006';
const OBSERVER = '46300000-0000-4000-8000-000000000007';
const OLD_OBSERVER = '46300000-0000-4000-8000-000000000008';
const RESOLVER = '46300000-0000-4000-8000-000000000009';

function letter(overrides: Partial<LetterDetailRow> = {}): LetterDetailRow {
  return {
    id: LETTER,
    typeId: TYPE,
    resolution: null,
    resolvedAt: null,
    executorId: null,
    resolverId: null,
    addresseeId: ADDRESSEE,
    projectId: null,
    responseDeadline: null,
    ...overrides,
  } as unknown as LetterDetailRow;
}

function setup(overrides: Partial<LetterDetailRow> = {}) {
  const letters = {
    update: vi.fn(async () => void 0),
    replaceParticipants: vi.fn(async () => ({ added: [] as string[], removed: [] as string[] })),
  };
  const events = { emit: vi.fn(async () => void 0) };
  const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  const origins = { countCreatedFrom: vi.fn(async () => 0) };
  const projects = {
    assertProjectAttachable: vi.fn(async () => void 0),
    assertTaskProjectVisible: vi.fn(async () => void 0),
  };
  const validator = { assertProjectAllowsType: vi.fn(async () => void 0) };
  // Открытый раунд сбора письма (#434): снятие при сборе — 409, добавление —
  // отметка «ждём».
  const press = {
    assertCanRemove: vi.fn(async () => void 0),
    syncAdded: vi.fn(async () => void 0),
  };
  const writer = new LetterResolutionWriter(
    letters as never,
    events as never,
    profiles as never,
    origins as never,
    projects as never,
    validator as never,
    press as never,
  );
  return {
    writer,
    letters,
    events,
    profiles,
    origins,
    projects,
    validator,
    press,
    row: letter(overrides),
  };
}

describe('LetterResolutionWriter (#463)', () => {
  it('изменения реквизитов — одна запись и одно событие letter_updated', async () => {
    const kit = setup();
    await kit.writer.apply(
      {} as never,
      kit.row,
      { resolution: 'Текст', executorId: EXECUTOR },
      ACTOR,
    );
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, {
      resolution: 'Текст',
      executorId: EXECUTOR,
    });
    expect(kit.events.emit).toHaveBeenCalledTimes(1);
    expect(kit.events.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      {
        letterId: LETTER,
        changes: [
          { field: 'resolution', from: null, to: 'Текст' },
          { field: 'executorId', from: null, to: EXECUTOR },
        ],
      },
      { actorId: ACTOR, aggregateType: 'letter', aggregateId: LETTER },
    );
  });

  it('без изменений — ни записи, ни событий', async () => {
    const kit = setup();
    await kit.writer.apply(
      {} as never,
      kit.row,
      { resolution: null, executorId: null, addresseeId: ADDRESSEE, projectId: null },
      ACTOR,
    );
    expect(kit.letters.update).not.toHaveBeenCalled();
    expect(kit.letters.replaceParticipants).not.toHaveBeenCalled();
    expect(kit.events.emit).not.toHaveBeenCalled();
  });

  it('неактивный сотрудник — 422 VALIDATION_FAILED с details.userIds', async () => {
    const kit = setup();
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce([]);
    await expect(
      kit.writer.apply({} as never, kit.row, { executorId: EXECUTOR }, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { userIds: [EXECUTOR] },
    });
    expect(kit.letters.update).not.toHaveBeenCalled();
  });

  it('адресат обязателен всегда: null — 422', async () => {
    const kit = setup();
    await expect(
      kit.writer.apply({} as never, kit.row, { addresseeId: null }, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { field: 'addresseeId' },
    });
    expect(kit.letters.update).not.toHaveBeenCalled();
  });

  it('проект заперт, пока из письма созданы поручения', async () => {
    const kit = setup();
    kit.origins.countCreatedFrom.mockResolvedValueOnce(1);
    await expect(
      kit.writer.apply({} as never, kit.row, { projectId: PROJECT }, ACTOR),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: { field: 'project' },
    });
    expect(kit.projects.assertProjectAttachable).not.toHaveBeenCalled();
    expect(kit.letters.update).not.toHaveBeenCalled();
  });

  it('свободный проект проверяется той же связью, что у регистрации (#665)', async () => {
    const kit = setup();
    await kit.writer.apply({} as never, kit.row, { projectId: PROJECT }, ACTOR);
    expect(kit.projects.assertProjectAttachable).toHaveBeenCalledWith(PROJECT);
    expect(kit.validator.assertProjectAllowsType).toHaveBeenCalledWith(TYPE, PROJECT);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, { projectId: PROJECT });
  });

  it('наблюдатели — дифф набора и событие состава', async () => {
    const kit = setup();
    kit.letters.replaceParticipants.mockResolvedValueOnce({
      added: [OBSERVER],
      removed: [OLD_OBSERVER],
    });
    await kit.writer.apply({} as never, kit.row, { observerIds: [OBSERVER] }, ACTOR);
    expect(kit.letters.replaceParticipants).toHaveBeenCalledWith({}, LETTER, 'observer', [
      OBSERVER,
    ]);
    expect(kit.letters.update).not.toHaveBeenCalled();
    expect(kit.events.emit).toHaveBeenCalledTimes(1);
    expect(kit.events.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId: LETTER, added: [OBSERVER], removed: [OLD_OBSERVER] },
      { actorId: ACTOR, aggregateType: 'letter', aggregateId: LETTER },
    );
  });

  it('получатели ознакомления пересобираются набором роли reader', async () => {
    const kit = setup();
    await kit.writer.apply({} as never, kit.row, { readerIds: [OBSERVER] }, ACTOR);
    expect(kit.letters.replaceParticipants).toHaveBeenCalledWith({}, LETTER, 'reader', [OBSERVER]);
    expect(kit.events.emit).not.toHaveBeenCalled();
  });

  it('добавленный при открытом сборе входит в раунд отметкой «ждём» (#434)', async () => {
    const kit = setup();
    kit.letters.replaceParticipants.mockResolvedValueOnce({ added: [OBSERVER], removed: [] });
    await kit.writer.apply({} as never, kit.row, { readerIds: [OBSERVER] }, ACTOR);
    expect(kit.press.syncAdded).toHaveBeenCalledWith({}, 'letter', LETTER, OBSERVER);
    expect(kit.press.assertCanRemove).not.toHaveBeenCalled();
  });

  it('снятие участника при открытом сборе — 409, как у задач (#434)', async () => {
    const kit = setup();
    kit.letters.replaceParticipants.mockResolvedValueOnce({ added: [], removed: [OLD_OBSERVER] });
    kit.press.assertCanRemove.mockRejectedValueOnce(
      DomainException.conflict('Press round is open for these participants', {
        userIds: [OLD_OBSERVER],
      }),
    );
    await expect(
      kit.writer.apply({} as never, kit.row, { observerIds: [] }, ACTOR),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT, details: { userIds: [OLD_OBSERVER] } });
    expect(kit.press.assertCanRemove).toHaveBeenCalledWith({}, 'letter', LETTER, [OLD_OBSERVER]);
    expect(kit.press.syncAdded).not.toHaveBeenCalled();
    expect(kit.events.emit).not.toHaveBeenCalled();
  });

  it('срок письма: ISO-момент ложится днём по часовому поясу компании', async () => {
    const kit = setup();
    // 21:30 UTC — в Минске (UTC+3) уже следующий день.
    await kit.writer.apply({} as never, kit.row, { deadline: '2026-12-01T21:30:00.000Z' }, ACTOR);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, {
      responseDeadline: new Date('2026-12-02T00:00:00.000Z'),
    });
    expect(kit.events.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      {
        letterId: LETTER,
        changes: [{ field: 'responseDeadline', from: null, to: '2026-12-02' }],
      },
      { actorId: ACTOR, aggregateType: 'letter', aggregateId: LETTER },
    );
  });

  it('очистка срока — null в колонке и изменение в событии', async () => {
    const kit = setup({ responseDeadline: new Date('2026-12-02T00:00:00.000Z') });
    await kit.writer.apply({} as never, kit.row, { deadline: null }, ACTOR);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, { responseDeadline: null });
  });
});

describe('LetterResolutionWriter: момент наложения резолюции (#463)', () => {
  const NOW = new Date('2026-12-07T12:00:00.000Z');
  const OLD = new Date('2026-12-01T09:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('назначение расписавшего — момент наложения в колонке, в событии поля нет', async () => {
    const kit = setup();
    await kit.writer.apply({} as never, kit.row, { resolverId: RESOLVER }, ACTOR);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, {
      resolverId: RESOLVER,
      resolvedAt: NOW,
    });
    expect(kit.events.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      { letterId: LETTER, changes: [{ field: 'resolverId', from: null, to: RESOLVER }] },
      { actorId: ACTOR, aggregateType: 'letter', aggregateId: LETTER },
    );
  });

  it('новая редакция текста при назначенном расписавшем — момент обновляется', async () => {
    const kit = setup({ resolverId: RESOLVER, resolution: 'Старый текст', resolvedAt: OLD });
    await kit.writer.apply({} as never, kit.row, { resolution: 'Новый текст' }, ACTOR);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, {
      resolution: 'Новый текст',
      resolvedAt: NOW,
    });
  });

  it('снятие расписавшего — подпись исчезает', async () => {
    const kit = setup({ resolverId: RESOLVER, resolvedAt: OLD });
    await kit.writer.apply({} as never, kit.row, { resolverId: null }, ACTOR);
    expect(kit.letters.update).toHaveBeenCalledWith({}, LETTER, {
      resolverId: null,
      resolvedAt: null,
    });
  });
});
