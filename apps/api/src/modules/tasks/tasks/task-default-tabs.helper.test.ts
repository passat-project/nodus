import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, PinnedCardTab } from '@nodus/contracts';

import { resolveTaskDefaultTabs } from './task-default-tabs.helper.js';

const USER: AuthUser = { id: 'u1', email: 'u1@nodus.by', displayName: 'User', permissions: [] };
const REG_ID = '00000000-0000-4000-8000-000000000010';
const VIEW_ID = '00000000-0000-4000-8000-000000000020';

describe('resolveTaskDefaultTabs (#637)', () => {
  it('фильтрует вкладки по правам реестра/списка, контексту и видимым связям (один запрос связей)', async () => {
    const tabs: PinnedCardTab[] = [
      {
        id: 'reg-rec',
        title: 'Выдачи',
        source: { kind: 'registry', registryId: REG_ID, scope: 'record' },
      },
      {
        id: 'reg-fld',
        title: 'Папка',
        source: { kind: 'registry', registryId: REG_ID, scope: 'folder' },
      },
      {
        id: 'view-prj',
        title: 'Задачи проекта',
        source: { kind: 'saved_view', viewId: VIEW_ID, scope: 'project' },
      },
      {
        id: 'chat-ok',
        title: 'Чат задания',
        source: { kind: 'related_chat', relationKind: 'blocks' },
      },
      {
        id: 'chat-none',
        title: 'Чат дубликата',
        source: { kind: 'related_chat', relationKind: 'duplicates' },
      },
      { id: 'rel', title: 'Связанные', source: { kind: 'related_records' } },
    ];
    const relations = {
      listOutgoing: vi.fn(async () => [{ kind: 'blocks' }]),
      listIncoming: vi.fn(async () => []),
    };
    const res = await resolveTaskDefaultTabs(
      tabs,
      { id: 'task-1', projectId: 'prj-1', nodeId: null },
      USER,
      {},
      {
        relations: relations as never,
        registries: { canViewRegistry: vi.fn(async () => true) } as never,
        savedViews: { canView: vi.fn(async () => true) } as never,
      },
    );
    expect(res.map((t) => t.id)).toEqual(['reg-rec', 'view-prj', 'chat-ok', 'rel']);
    expect(relations.listOutgoing).toHaveBeenCalledTimes(1);
    expect(relations.listIncoming).toHaveBeenCalledTimes(1);
  });

  it('без проекта скрывает вкладки со scope=project, без relations скрывает related_chat', async () => {
    const tabs: PinnedCardTab[] = [
      {
        id: 'view-prj',
        title: 'Проект',
        source: { kind: 'saved_view', viewId: VIEW_ID, scope: 'project' },
      },
      { id: 'chat', title: 'Чат', source: { kind: 'related_chat', relationKind: 'relates' } },
    ];
    const res = await resolveTaskDefaultTabs(
      tabs,
      { id: 'task-1', projectId: null, nodeId: null },
      USER,
      {},
      { savedViews: { canView: vi.fn(async () => true) } as never },
    );
    expect(res).toEqual([]);
  });
});
