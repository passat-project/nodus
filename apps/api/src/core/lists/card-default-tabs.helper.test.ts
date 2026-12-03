import { describe, expect, it, vi } from 'vitest';
import type { PinnedCardTab } from '@nodus/contracts';

import { assertDefaultTabsForHost, filterVisibleDefaultTabs } from './card-default-tabs.helper.js';

const REG_OK = '00000000-0000-4000-8000-000000000010';
const REG_DENIED = '00000000-0000-4000-8000-000000000011';
const VIEW_OK = '00000000-0000-4000-8000-000000000020';
const VIEW_DENIED = '00000000-0000-4000-8000-000000000021';
const ACTOR = { id: '00000000-0000-4000-8000-000000000001', permissions: [] };

describe('card-default-tabs.helper (#637)', () => {
  it('assertDefaultTabsForHost: отклоняет несовместимые источники и рамки (422)', () => {
    expect(() =>
      assertDefaultTabsForHost(
        [{ id: 't1', title: 'Чат', source: { kind: 'related_chat', relationKind: 'relates' } }],
        'letter',
      ),
    ).toThrow(/not allowed/i);

    expect(() =>
      assertDefaultTabsForHost(
        [
          {
            id: 't2',
            title: 'Реестр',
            source: { kind: 'registry', registryId: REG_OK, scope: 'record' },
          },
        ],
        'project',
      ),
    ).toThrow(/not allowed/i);

    expect(() =>
      assertDefaultTabsForHost(
        [
          {
            id: 't3',
            title: 'Реестр',
            source: { kind: 'registry', registryId: REG_OK, scope: 'project' },
          },
          {
            id: 't4',
            title: 'Список',
            source: { kind: 'saved_view', viewId: VIEW_OK, scope: 'project' },
          },
        ],
        'project',
      ),
    ).not.toThrow();
  });

  it('filterVisibleDefaultTabs: fail-closed скрывает закрытые реестры, списки и невидимые связи', async () => {
    const tabs: PinnedCardTab[] = [
      {
        id: 'r-ok',
        title: 'Открытый реестр',
        source: { kind: 'registry', registryId: REG_OK, scope: 'record' },
      },
      {
        id: 'r-no',
        title: 'Закрытый реестр',
        source: { kind: 'registry', registryId: REG_DENIED, scope: 'record' },
      },
      {
        id: 'v-ok',
        title: 'Список OK',
        source: { kind: 'saved_view', viewId: VIEW_OK, scope: 'project' },
      },
      {
        id: 'v-no',
        title: 'Список скрыт',
        source: { kind: 'saved_view', viewId: VIEW_DENIED, scope: 'project' },
      },
      {
        id: 'c-ok',
        title: 'Чат задания',
        source: { kind: 'related_chat', relationKind: 'blocks' },
      },
      {
        id: 'c-no',
        title: 'Чат скрыт',
        source: { kind: 'related_chat', relationKind: 'duplicates' },
      },
      { id: 'rel', title: 'Связанные', source: { kind: 'related_records' } },
    ];

    const canViewRegistry = vi.fn(async (id: string) => id === REG_OK);
    const canViewSavedView = vi.fn(async (id: string) => id === VIEW_OK);
    const hasVisibleRelatedTask = vi.fn(async (kind: string) => kind === 'blocks');

    const visible = await filterVisibleDefaultTabs(tabs, 'task', ACTOR, {
      canViewRegistry,
      canViewSavedView,
      hasVisibleRelatedTask,
    });
    expect(visible.map((t) => t.id)).toEqual(['r-ok', 'v-ok', 'c-ok', 'rel']);

    // Без провайдеров — fail-closed (остаётся только related_records).
    const failClosed = await filterVisibleDefaultTabs(tabs, 'task', ACTOR, {});
    expect(failClosed.map((t) => t.id)).toEqual(['rel']);
  });

  it('filterVisibleDefaultTabs: скрывает рамки project и folder при отсутствии контекста записи', async () => {
    const tabs: PinnedCardTab[] = [
      {
        id: 'rec',
        title: 'Эта задача',
        source: { kind: 'registry', registryId: REG_OK, scope: 'record' },
      },
      {
        id: 'fld',
        title: 'Эта папка',
        source: { kind: 'registry', registryId: REG_OK, scope: 'folder' },
      },
      {
        id: 'prj',
        title: 'Этот проект',
        source: { kind: 'saved_view', viewId: VIEW_OK, scope: 'project' },
      },
    ];
    const visible = await filterVisibleDefaultTabs(tabs, 'task', ACTOR, {
      context: { hasProject: false, hasFolder: false },
      canViewRegistry: async () => true,
      canViewSavedView: async () => true,
    });
    expect(visible.map((t) => t.id)).toEqual(['rec']);
  });
});
