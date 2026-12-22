import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import type { PrismaService } from '../../../core/database/prisma.service.js';
import type { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import type { ProjectChatReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ChatMembershipReader } from '../membership-reader.port.js';
import { BacklinksController } from './backlinks.controller.js';
import { BacklinksRepository, type BacklinkQueryRow } from './backlinks.repository.js';
import { BacklinksService, buildBacklinkSnippet } from './backlinks.service.js';

const USER: AuthUser = {
  id: '00000000-0000-4000-8000-0000000000a1',
  email: 'a@test.local',
  displayName: 'Алиса',
  permissions: [],
};
const PEER = '00000000-0000-4000-8000-0000000000a2';
const TARGET_ID = '00000000-0000-4000-8000-000000000101';

/** Создаёт инстанс BacklinksService с настраиваемыми моками портов. */
function makeService(
  overrides: {
    flagEnabled?: boolean;
    canViewTask?: boolean;
    canViewLetter?: boolean;
    canViewProject?: boolean;
    nodePreview?: boolean;
    rows?: BacklinkQueryRow[];
    hasMore?: boolean;
  } = {},
) {
  const repo = {
    countVisible: vi.fn(async () => 3),
    listVisible: vi.fn(async () => ({
      rows: overrides.rows ?? [],
      hasMore: overrides.hasMore ?? false,
    })),
    directPeerIds: vi.fn(
      async (convIds: readonly string[]) =>
        new Map<string, string | null>(convIds.map((id) => [id, id === 'c-direct' ? PEER : null])),
    ),
  } as unknown as BacklinksRepository;

  const flags = {
    isEnabled: vi.fn(async () => overrides.flagEnabled ?? true),
  } as unknown as FeatureFlagService;

  const memberships = {
    readableConversationIds: vi.fn(async () => ['c-1']),
  } as unknown as ChatMembershipReader;

  const userProfiles = {
    findRefs: vi.fn(async () => [
      { id: USER.id, displayName: 'Алиса', avatarUrl: null },
      { id: PEER, displayName: 'Боб', avatarUrl: '/ava.png' },
    ]),
  } as unknown as UserProfileReader;

  const taskChat = {
    canView: vi.fn(async () => overrides.canViewTask ?? true),
    refs: vi.fn(async () => [{ id: 't-1', number: 42, title: 'Кровля' }]),
  } as unknown as TaskChatReader;

  const letterChat = {
    canView: vi.fn(async () => overrides.canViewLetter ?? true),
    refs: vi.fn(async () => [{ id: 'l-1', regNumber: 'Вх-12', subject: 'Запрос' }]),
  } as unknown as LetterChatReader;

  const projectChat = {
    canView: vi.fn(async () => overrides.canViewProject ?? true),
    refs: vi.fn(async () => [{ id: 'p-1', name: 'ЖК Парк' }]),
    refsFor: vi.fn(async (_actor: AuthUser, ids: readonly string[]) =>
      ids.includes('p-1') ? [{ id: 'p-1', name: 'ЖК Парк' }] : [],
    ),
  } as unknown as ProjectChatReader;

  const nodeRef = {
    findVisiblePreview: vi.fn(async () =>
      overrides.nodePreview === false ? null : { id: TARGET_ID },
    ),
    refs: vi.fn(async () => [{ id: 'n-1', name: 'Раздел КР', deleted: false }]),
  } as unknown as NodeRefReader;

  const projectReader = {
    viewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [] as string[] })),
    refsFor: vi.fn(async (_actor: AuthUser, ids: readonly string[]) =>
      ids.includes('p-1') ? [{ id: 'p-1', name: 'ЖК Парк' }] : [],
    ),
  };

  const service = new BacklinksService(
    repo,
    flags,
    memberships,
    userProfiles,
    taskChat,
    letterChat,
    projectChat,
    nodeRef,
    projectReader as never,
  );
  return { service, repo };
}

describe('buildBacklinkSnippet (#1395)', () => {
  it('очищает markdown-разметку и сохраняет короткий текст целиком', () => {
    expect(buildBacklinkSnippet('Проверить **задачу** и _срочно_ ответить')).toBe(
      'Проверить задачу и срочно ответить',
    );
  });

  it('обрезает длинный текст до 240 символов, не разрывая токен portal:// на границе', () => {
    const prefix = 'Обсуждение по разделу '.repeat(10);
    const token = 'portal://task/11111111-1111-4111-8111-111111111111';
    const result = buildBacklinkSnippet(`${prefix}${token} и продолжение текста`);
    expect(result.endsWith('…')).toBe(true);
    expect(result).not.toContain('portal://');
    expect(result.length).toBeLessThanOrEqual(241);
  });

  it('обрезает длинное слово без пробелов жёстко до лимита с многоточием', () => {
    const result = buildBacklinkSnippet('А'.repeat(300));
    expect(result.endsWith('…')).toBe(true);
    expect(result.length).toBe(241);
  });
});

describe('BacklinksService, BacklinksController и BacklinksRepository (#1395)', () => {
  it('Замок 1: отдаёт NOT_FOUND при выключенном флаге или невидимой цели всех 4 видов', async () => {
    const disabled = makeService({ flagEnabled: false }).service;
    for (const kind of ['task', 'letter', 'project', 'project_node'] as const) {
      await expect(disabled.count(USER, kind, TARGET_ID)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
    await expect(
      makeService({ canViewTask: false }).service.count(USER, 'task', TARGET_ID),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      makeService({ canViewLetter: false }).service.count(USER, 'letter', TARGET_ID),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      makeService({ canViewProject: false }).service.count(USER, 'project', TARGET_ID),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      makeService({ nodePreview: false }).service.count(USER, 'project_node', TARGET_ID),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('гидратирует заголовки всех типов бесед и формирует nextCursor', async () => {
    const createdAt = new Date('2026-12-11T10:00:00.000Z');
    const makeRow = (
      id: string,
      conversationId: string,
      conversationType: BacklinkQueryRow['conversationType'],
      extra: Partial<BacklinkQueryRow> = {},
    ): BacklinkQueryRow => ({
      id,
      messageId: `00000000-0000-4000-8000-00000000000${id}`,
      conversationId,
      threadRootId: null,
      authorId: USER.id,
      source: 'manual',
      createdAt,
      createdAtIso: createdAt.toISOString(),
      messageText: 'Текст ссылки',
      conversationType,
      conversationTitle: null,
      conversationProjectId: 'p-1',
      conversationTaskId: null,
      conversationLetterId: null,
      conversationNodeId: null,
      ...extra,
    });

    const rows: BacklinkQueryRow[] = [
      makeRow('1', 'c-direct', 'direct'),
      makeRow('2', 'c-notes', 'direct'),
      makeRow('3', 'c-chan', 'project_channel', { conversationTitle: 'Канал ЖК' }),
      makeRow('4', 'c-pchat', 'project_chat', { conversationTitle: 'Чат ЖК' }),
      makeRow('5', 'c-node', 'project_node', { conversationNodeId: 'n-1' }),
      makeRow('6', 'c-task', 'task', { conversationTaskId: 't-1' }),
      makeRow('7', 'c-letter', 'letter', { conversationLetterId: 'l-1' }),
      makeRow('8', 'c-group', 'group', { conversationTitle: 'Общая' }),
    ];

    const { service } = makeService({ rows, hasMore: true });
    const controller = new BacklinksController(service);

    expect(await controller.count(USER, { entityKind: 'task', entityId: TARGET_ID })).toEqual({
      count: 3,
    });

    const page = await controller.list(USER, {
      entityKind: 'project',
      entityId: TARGET_ID,
      limit: 20,
    });
    expect(page.items.map((i) => i.conversationTitle)).toEqual([
      'Боб',
      'Заметки',
      'Канал ЖК',
      'Чат ЖК',
      'Раздел КР',
      'ПП-42 Кровля',
      'Вх-12 Запрос',
      'Общая',
    ]);
    expect(page.items[0]?.projectName).toBe('ЖК Парк');
    expect(page.nextCursor).not.toBeNull();

    // Секретный проект, отсутствующий в `projectReader.refsFor`, скрывает имя (`projectName: null`, #1711).
    const secretRow = makeRow('9', 'c-sec', 'group', {
      conversationTitle: 'Чат',
      conversationProjectId: 'p-secret',
    });
    const secretPage = await makeService({ rows: [secretRow] }).service.list(USER, {
      entityKind: 'task',
      entityId: TARGET_ID,
      limit: 20,
    });
    expect(secretPage.items[0]?.projectName).toBeNull();

    // Повторный вызов с курсором декодирует его без ошибок.
    const next = await service.list(USER, {
      entityKind: 'letter',
      entityId: TARGET_ID,
      cursor: page.nextCursor!,
      limit: 20,
    });
    expect(next.items).toHaveLength(8);

    // Невалидная дата в курсоре отсекается как 400 VALIDATION_FAILED (без PG 22007).
    const badCursor = Buffer.from(
      JSON.stringify({ createdAt: 'not-a-date', messageId: TARGET_ID }),
    ).toString('base64url');
    await expect(
      service.list(USER, { entityKind: 'task', entityId: TARGET_ID, cursor: badCursor, limit: 20 }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('BacklinksRepository: пустой readableIds даёт 0/[], непустой — маппит строки и directPeerIds', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ cnt: 2 }])
      .mockResolvedValueOnce([
        {
          id: 'e1',
          message_id: 'm1',
          conversation_id: 'c1',
          thread_root_id: null,
          author_id: USER.id,
          source: 'manual',
          created_at: new Date('2026-12-11T10:00:00.000Z'),
          created_at_iso: '2026-12-11T10:00:00.000000Z',
          message_text: 'Привет',
          conversation_type: 'group',
          conversation_title: 'Чат',
          conversation_project_id: null,
          conversation_task_id: null,
          conversation_letter_id: null,
          conversation_node_id: null,
        },
        {
          id: 'e2',
          message_id: 'm2',
          conversation_id: 'c1',
          thread_root_id: null,
          author_id: USER.id,
          source: 'ai_suggested',
          created_at: new Date('2026-12-11T09:00:00.000Z'),
          created_at_iso: '2026-12-11T09:00:00.000000Z',
          message_text: 'Ещё',
          conversation_type: 'group',
          conversation_title: 'Чат',
          conversation_project_id: null,
          conversation_task_id: null,
          conversation_letter_id: null,
          conversation_node_id: null,
        },
      ]);
    const findMany = vi.fn(async () => [
      { conversationId: 'c-direct', userId: USER.id },
      { conversationId: 'c-direct', userId: PEER },
    ]);
    const repo = new BacklinksRepository({
      $queryRaw: queryRaw,
      conversationMember: { findMany },
    } as unknown as PrismaService);

    expect(await repo.countVisible('task', TARGET_ID, [])).toBe(0);
    expect(await repo.listVisible('task', TARGET_ID, [], { cursor: null, limit: 10 })).toEqual({
      rows: [],
      hasMore: false,
    });
    expect(await repo.countVisible('task', TARGET_ID, ['c1'])).toBe(2);

    const listed = await repo.listVisible('task', TARGET_ID, ['c1'], {
      cursor: { createdAt: '2026-12-11T11:00:00.000Z', messageId: TARGET_ID },
      limit: 1,
    });
    expect(listed.hasMore).toBe(true);
    expect(listed.rows).toHaveLength(1);
    expect(listed.rows[0]?.messageId).toBe('m1');

    expect(await repo.directPeerIds([], USER.id)).toEqual(new Map());
    const peers = await repo.directPeerIds(['c-direct', 'c-self'], USER.id);
    expect(peers.get('c-direct')).toBe(PEER);
    expect(peers.get('c-self')).toBeNull();
  });
});
