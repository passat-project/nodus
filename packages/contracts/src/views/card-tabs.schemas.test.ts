import { describe, expect, it } from 'vitest';

import {
  extractSourceTabId,
  isCardTabAllowedForHost,
  isPersonalTabId,
  isPinnedTabId,
  parsePinnedCardTabs,
  personalTabId,
  pinnedCardTabsSchema,
  pinnedTabId,
} from './card-tabs.schemas.js';

const REG_ID = '00000000-0000-4000-8000-000000000010';
const VIEW_ID = '00000000-0000-4000-8000-000000000020';

describe('card-tabs.schemas (#637)', () => {
  it('валидирует все 4 источника и отклоняет дубликаты id', () => {
    const valid = pinnedCardTabsSchema.parse([
      {
        id: 't1',
        title: 'Выдачи',
        source: { kind: 'registry', registryId: REG_ID, scope: 'record' },
      },
      {
        id: 't2',
        title: 'Задачи проекта',
        source: { kind: 'saved_view', viewId: VIEW_ID, scope: 'project' },
      },
      {
        id: 't3',
        title: 'Чат задания',
        source: { kind: 'related_chat', relationKind: 'blocks' },
      },
      {
        id: 't4',
        title: 'Связанные записи',
        source: { kind: 'related_records' },
      },
    ]);
    expect(valid).toHaveLength(4);

    const dup = pinnedCardTabsSchema.safeParse([valid[0], { ...valid[1], id: 't1' }]);
    expect(dup.success).toBe(false);
  });

  it('parsePinnedCardTabs: отбрасывает битые записи и дубликаты, не падая', () => {
    const parsed = parsePinnedCardTabs([
      {
        id: 'ok1',
        title: 'Реестр',
        source: { kind: 'registry', registryId: REG_ID, scope: 'project' },
      },
      { id: 'ok1', title: 'Дубль', source: { kind: 'related_records' } },
      { id: 'bad', title: '', source: { kind: 'unknown' } },
      null,
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.id).toBe('ok1');
    expect(parsePinnedCardTabs('not-array')).toEqual([]);
  });

  it('isCardTabAllowedForHost: проверяет совместимость источника и рамки с видом карточки', () => {
    expect(
      isCardTabAllowedForHost(
        { kind: 'registry', registryId: REG_ID, scope: 'project' },
        'project',
      ),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'registry', registryId: REG_ID, scope: 'record' }, 'project'),
    ).toBe(false);
    expect(
      isCardTabAllowedForHost({ kind: 'related_chat', relationKind: 'relates' }, 'project'),
    ).toBe(false);
    expect(isCardTabAllowedForHost({ kind: 'related_records' }, 'project')).toBe(false);

    expect(
      isCardTabAllowedForHost({ kind: 'registry', registryId: REG_ID, scope: 'record' }, 'letter'),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'registry', registryId: REG_ID, scope: 'folder' }, 'letter'),
    ).toBe(false);
    expect(
      isCardTabAllowedForHost({ kind: 'saved_view', viewId: VIEW_ID, scope: 'folder' }, 'letter'),
    ).toBe(false);
    expect(
      isCardTabAllowedForHost({ kind: 'saved_view', viewId: VIEW_ID, scope: 'project' }, 'letter'),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'related_chat', relationKind: 'relates' }, 'letter'),
    ).toBe(false);
    expect(isCardTabAllowedForHost({ kind: 'related_records' }, 'letter')).toBe(true);

    expect(
      isCardTabAllowedForHost({ kind: 'related_chat', relationKind: 'precedes' }, 'task'),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'registry', registryId: REG_ID, scope: 'folder' }, 'task'),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'report', reportId: VIEW_ID, scope: 'project' }, 'project'),
    ).toBe(true);
    expect(
      isCardTabAllowedForHost({ kind: 'report', reportId: VIEW_ID, scope: 'project' }, 'task'),
    ).toBe(false);
    expect(
      isCardTabAllowedForHost({ kind: 'report', reportId: VIEW_ID, scope: 'project' }, 'letter'),
    ).toBe(false);
  });

  it('runtime-id префиксы pinned: и personal: корректно распознаются и разбираются', () => {
    const p = pinnedTabId('abc');
    const c = personalTabId('xyz');
    expect(isPinnedTabId(p)).toBe(true);
    expect(isPersonalTabId(p)).toBe(false);
    expect(extractSourceTabId(p)).toBe('abc');
    expect(isPersonalTabId(c)).toBe(true);
    expect(isPinnedTabId(c)).toBe(false);
    expect(extractSourceTabId(c)).toBe('xyz');
    expect(extractSourceTabId('chat')).toBeNull();
  });
});
