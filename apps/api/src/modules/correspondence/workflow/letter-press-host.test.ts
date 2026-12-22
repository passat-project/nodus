import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { LetterPressHost } from './letter-press-host.js';

/**
 * Хост сбора категории `letter` (#463): письменные детали цикла — блокировка
 * строки, право управлять сбором (расписавший или канцелярия), люди
 * источников (роли письма и атрибут «Сотрудники»), видимость
 * конфиденциального письма и чтения публикации.
 */

const LETTER = '46300000-0000-4000-8000-000000000101';
const TYPE = '46300000-0000-4000-8000-000000000102';
const STAGE = '46300000-0000-4000-8000-000000000103';
const REGISTRAR = '46300000-0000-4000-8000-000000000104';
const ADDRESSEE = '46300000-0000-4000-8000-000000000105';
const READER_1 = '46300000-0000-4000-8000-000000000106';
const READER_2 = '46300000-0000-4000-8000-000000000107';
const RESOLVER = '46300000-0000-4000-8000-000000000108';
const STRANGER = '46300000-0000-4000-8000-000000000109';
const FIELD_USERS = 'a0000000-0000-4000-8000-000000000001';
const FIELD_TEXT = 'a0000000-0000-4000-8000-000000000002';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: LETTER,
    typeId: TYPE,
    workflowId: 'wf-letter',
    stageId: STAGE,
    systemState: 'active',
    direction: 'incoming',
    registeredAt: new Date('2026-12-01T09:00:00Z'),
    registrarId: REGISTRAR,
    addresseeId: ADDRESSEE,
    executorId: null,
    resolverId: RESOLVER,
    projectId: null,
    createdBy: REGISTRAR,
    confidential: false,
    customFields: {},
    deletedAt: null,
    ...overrides,
  };
}

const RECORD = {
  id: LETTER,
  stageId: STAGE,
  workflowId: 'wf-letter',
  typeId: TYPE,
  projectId: null,
  creatorId: REGISTRAR,
  systemState: 'active',
};

function host(
  overrides: Record<string, unknown> = {},
  participants: { userId: string; role: string }[] = [],
  holders: Partial<Record<Permission, string[]>> = {},
) {
  const letters = {
    findDetailById: vi.fn(async (): Promise<Record<string, unknown> | null> => row(overrides)),
    participants: vi.fn(async () => participants),
    lock: vi.fn(async () => void 0),
  };
  const hostRepo = {
    liveIdsInStages: vi.fn(async () => [LETTER]),
    openTransitionIdsForWorkflow: vi.fn(async () => ['tr-press']),
    openRecordsForWorkflow: vi.fn(async () => []),
  };
  const customFields = {
    definitions: vi.fn(async () => [
      { id: FIELD_USERS, name: 'Сотрудники', type: 'user', settings: { multiple: true } },
      { id: FIELD_TEXT, name: 'Текст', type: 'text' },
    ]),
  };
  const users = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  // Права участников раунда — порт ролей: держатели права одним запросом.
  const membership = {
    holdersOf: vi.fn(async (permission: Permission) =>
      (holders[permission] ?? []).map((id) => ({ id, displayName: `holder:${id}` })),
    ),
  };
  const events = {
    updated: vi.fn(),
    submitted: vi.fn(),
    returned: vi.fn(),
    completionBlocked: vi.fn(),
    started: vi.fn(),
  };
  const service = new LetterPressHost(
    letters as never,
    hostRepo as never,
    customFields as never,
    users as never,
    membership as never,
    events as never,
  );
  return { service, letters, hostRepo, customFields, users, membership, events };
}

const user = (permissions: string[] = [], id = READER_1) => ({ id, permissions }) as never;

describe('LetterPressHost (#463)', () => {
  it('категория и причины сбора — словарь письма', () => {
    const { service } = host();
    expect(LetterPressHost.pressCategory).toBe('letter');
    expect(service.category).toBe('letter');
    expect(service.reasons.excluded).toBe('Снят');
    expect(service.reasons.gateLabels.fields_required).toBe('Не заполнены обязательные поля');
  });

  it('блокировка: строка письма, запись сбора — из свежей строки', async () => {
    const { service, letters } = host({ projectId: 'p1' });
    const record = await service.lockForPress({} as never, LETTER);
    expect(letters.lock).toHaveBeenCalledWith(expect.anything(), LETTER);
    expect(record).toEqual({ ...RECORD, projectId: 'p1' });
  });

  it('удалённое письмо записи сбора не даёт', async () => {
    const { service } = host({ deletedAt: new Date('2026-12-02T00:00:00Z') });
    await expect(service.lockForPress({} as never, LETTER)).rejects.toThrow(/not found/);
    await expect(service.record({} as never, LETTER)).resolves.toBeNull();
  });

  it('право управлять: расписавший и канцелярия, прочий получатель — нет', async () => {
    const { service } = host();
    await expect(service.canManage({} as never, RECORD, user([], RESOLVER))).resolves.toBe(true);
    await expect(
      service.canManage({} as never, RECORD, user([Permission.CORRESPONDENCE_REGISTER], STRANGER)),
    ).resolves.toBe(true);
    await expect(service.canManage({} as never, RECORD, user([], READER_1))).resolves.toBe(false);
  });

  it('источник «роль»: люди ролей письма и строки участников', async () => {
    const { service } = host({ addresseeId: ADDRESSEE, executorId: null }, [
      { userId: READER_1, role: 'reader' },
      { userId: READER_2, role: 'reader' },
      { userId: STRANGER, role: 'observer' },
    ]);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'role', roles: ['addressee', 'reader'] }),
    ).resolves.toEqual([ADDRESSEE, READER_1, READER_2]);
  });

  it('источник «поле»: атрибут «Сотрудники», не-сотрудник пуст', async () => {
    const { service, customFields } = host({
      customFields: { [FIELD_USERS]: [READER_2, READER_1], [FIELD_TEXT]: READER_1 },
    });
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'field', field: `cf.${FIELD_USERS}` }),
    ).resolves.toEqual([READER_2, READER_1]);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'field', field: `cf.${FIELD_TEXT}` }),
    ).resolves.toEqual([]);
    expect(customFields.definitions).toHaveBeenCalledWith(
      { target: { kind: 'process_type', id: TYPE } },
      {},
    );
  });

  it('соисполнителей у письма нет — источник пуст; общие источники — движок', async () => {
    const { service } = host();
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'coexecutors' }),
    ).resolves.toEqual([]);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'assignee_and_coexecutors' }),
    ).resolves.toEqual([]);
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'employees', userIds: [READER_1] }),
    ).resolves.toBeNull();
    await expect(
      service.sourcePeople({} as never, RECORD, { kind: 'all_employees' }),
    ).resolves.toBeNull();
  });

  it('видимость: конфиденциальное письмо — только круг письма (#461, security)', async () => {
    const { service } = host({ confidential: true }, [{ userId: READER_1, role: 'reader' }]);
    await expect(
      service.visibleOnly({} as never, RECORD, [READER_1, READER_2, STRANGER, REGISTRAR]),
    ).resolves.toEqual([READER_1, REGISTRAR]);
  });

  it('видимость: держатель «видеть конфиденциальные» проходит с РЕАЛЬНЫМ правом', async () => {
    const { service, membership } = host(
      { confidential: true },
      [{ userId: READER_1, role: 'reader' }],
      { [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]: [STRANGER] },
    );
    await expect(
      service.visibleOnly({} as never, RECORD, [READER_1, READER_2, STRANGER, REGISTRAR]),
    ).resolves.toEqual([READER_1, STRANGER, REGISTRAR]);
    // Права читаются пачкой: один запрос держателей на раунд, не по человеку.
    expect(membership.holdersOf).toHaveBeenCalledTimes(1);
    expect(membership.holdersOf).toHaveBeenCalledWith(
      Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL,
      {},
    );
  });

  it('видимость: незарегистрированное письмо — только держатели регистрации', async () => {
    const { service, letters, membership } = host({ registeredAt: null }, [], {
      [Permission.CORRESPONDENCE_REGISTER]: [REGISTRAR],
    });
    await expect(
      service.visibleOnly({} as never, RECORD, [READER_1, REGISTRAR, STRANGER]),
    ).resolves.toEqual([REGISTRAR]);
    expect(membership.holdersOf).toHaveBeenCalledWith(Permission.CORRESPONDENCE_REGISTER, {});
    // Круг обсуждения незарегистрированному видимость не расширяет — не читаем.
    expect(letters.participants).not.toHaveBeenCalled();
  });

  it('видимость: обычное письмо источники не режет и права не читает', async () => {
    const { service, membership } = host();
    await expect(service.visibleOnly({} as never, RECORD, [READER_1, STRANGER])).resolves.toEqual([
      READER_1,
      STRANGER,
    ]);
    expect(membership.holdersOf).not.toHaveBeenCalled();
  });

  it('публикация: живые письма стадий и открытые кнопки — через хост', async () => {
    const { service, hostRepo } = host();
    await expect(service.liveIdsInStages('wf-letter', [STAGE])).resolves.toEqual([LETTER]);
    await expect(service.openTransitionIdsForWorkflow('wf-letter')).resolves.toEqual(['tr-press']);
    await expect(service.openRecordsForWorkflow('wf-letter')).resolves.toEqual([]);
    expect(hostRepo.liveIdsInStages).toHaveBeenCalledWith('wf-letter', [STAGE]);
    expect(hostRepo.openTransitionIdsForWorkflow).toHaveBeenCalledWith('wf-letter', undefined);
  });

  it('submitEffects (#464 security): отклоняет esign (422) и чужого подписанта (403) до закрытия раунда', async () => {
    const { service } = host();
    await expect(
      service.submitEffects({} as never, RECORD, user([], READER_1), {
        confirmActor: { method: 'esign' },
      } as never),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(
      service.submitEffects(
        {} as never,
        RECORD,
        user([Permission.CORRESPONDENCE_REGISTER], READER_1),
        { confirmActor: { method: 'paper', actorUserId: READER_2 } },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    await expect(
      service.submitEffects({} as never, RECORD, user([], READER_1), {
        confirmActor: { method: 'paper', actorUserId: READER_1 },
      }),
    ).resolves.toEqual({ timeEntryId: null, fileCount: null });
  });

  it('видимость конфиденциального незарегистрированного исходящего: учитывает оба права', async () => {
    const { service } = host(
      {
        direction: 'outgoing',
        registeredAt: null,
        systemState: 'active',
        confidential: true,
        createdBy: READER_1,
        signedById: null,
      },
      [{ userId: READER_2, role: 'round' }],
      {
        [Permission.CORRESPONDENCE_REGISTER]: [REGISTRAR],
        [Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]: [STRANGER],
      },
    );
    // До подписи канцелярия без view_confidential не видит конфиденциальное исходящее.
    await expect(
      service.visibleOnly({} as never, RECORD, [READER_1, READER_2, REGISTRAR, STRANGER]),
    ).resolves.toEqual([READER_1, READER_2, STRANGER]);
  });
});
