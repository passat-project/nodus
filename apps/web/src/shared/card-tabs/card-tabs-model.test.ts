import { describe, expect, it } from 'vitest';
import type { PinnedCardTab } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';

import {
  allowedScopesFor,
  allowedSourcesFor,
  buildSourceTabDefs,
  isScopeAvailableInContext,
  resolveRegistryDefaultContext,
  resolveRegistryScope,
  resolveVisibleSourceTabs,
  type CardTabHostContext,
  type CardTabRelatedTask,
} from './card-tabs-model.js';

const REG_A = '00000000-0000-4000-8000-000000000010';
const REG_B = '00000000-0000-4000-8000-000000000011';
const VIEW_A = '00000000-0000-4000-8000-000000000020';
const VIEW_DEL = '00000000-0000-4000-8000-000000000021';

describe('card-tabs-model (#637)', () => {
  it('allowedSourcesFor и allowedScopesFor отражают допустимые источники и рамки по виду карточки', () => {
    expect(allowedSourcesFor('project')).toEqual(['registry', 'saved_view']);
    expect(allowedSourcesFor('letter')).toEqual(['registry', 'saved_view', 'related_records']);
    expect(allowedSourcesFor('task')).toEqual([
      'registry',
      'saved_view',
      'related_chat',
      'related_records',
    ]);

    expect(allowedScopesFor('project', 'registry')).toEqual(['project']);
    expect(allowedScopesFor('letter', 'registry')).toEqual(['record', 'project']);
    expect(allowedScopesFor('letter', 'saved_view')).toEqual(['project']);
    expect(allowedScopesFor('task', 'registry')).toEqual(['record', 'folder', 'project']);
    expect(allowedScopesFor('task', 'saved_view')).toEqual(['folder', 'project']);
  });

  it('isScopeAvailableInContext, resolveRegistryScope и resolveRegistryDefaultContext', () => {
    const taskFull: CardTabHostContext = {
      hostKind: 'task',
      recordId: 't1',
      projectId: 'p1',
      nodeId: 'n1',
    };
    const taskLoose: CardTabHostContext = {
      hostKind: 'task',
      recordId: 't2',
      projectId: null,
      nodeId: null,
    };

    expect(isScopeAvailableInContext('record', taskLoose)).toBe(true);
    expect(isScopeAvailableInContext('project', taskLoose)).toBe(false);
    expect(isScopeAvailableInContext('folder', taskLoose)).toBe(false);
    expect(isScopeAvailableInContext('project', taskFull)).toBe(true);
    expect(isScopeAvailableInContext('folder', taskFull)).toBe(true);

    expect(resolveRegistryScope(taskFull, 'record')).toEqual({ kind: 'task', id: 't1' });
    expect(resolveRegistryScope(taskFull, 'folder')).toEqual({ kind: 'node', id: 'n1' });
    expect(resolveRegistryScope(taskFull, 'project')).toEqual({ kind: 'project', id: 'p1' });
    expect(resolveRegistryScope(taskLoose, 'project')).toBeNull();
    expect(
      resolveRegistryScope({ hostKind: 'letter', recordId: 'l1', projectId: 'p1' }, 'record'),
    ).toEqual({
      kind: 'letter',
      id: 'l1',
    });
    expect(
      resolveRegistryScope({ hostKind: 'project', recordId: 'p1', projectId: 'p1' }, 'project'),
    ).toEqual({
      kind: 'project',
      id: 'p1',
    });

    expect(resolveRegistryDefaultContext(taskFull, 'record')).toEqual({
      projectId: 'p1',
      nodeId: 'n1',
      taskId: 't1',
    });
    expect(resolveRegistryDefaultContext(taskFull, 'folder')).toEqual({
      projectId: 'p1',
      nodeId: 'n1',
    });
    expect(resolveRegistryDefaultContext(taskFull, 'project')).toEqual({ projectId: 'p1' });
    expect(
      resolveRegistryDefaultContext(
        { hostKind: 'letter', recordId: 'l1', projectId: 'p1' },
        'record',
      ),
    ).toEqual({
      projectId: 'p1',
      letterId: 'l1',
    });
  });

  it('resolveVisibleSourceTabs: закреплённые первыми, личные после, удалённые и чужие рамки скрыты', () => {
    const host: CardTabHostContext = {
      hostKind: 'task',
      recordId: 't1',
      projectId: 'p1',
      nodeId: null,
    };
    const defaultTabs: PinnedCardTab[] = [
      {
        id: 'd1',
        title: 'Выдачи',
        source: { kind: 'registry', registryId: REG_A, scope: 'record' },
      },
      {
        id: 'd2',
        title: 'Папка (нет)',
        source: { kind: 'registry', registryId: REG_A, scope: 'folder' },
      },
      { id: 'd3', title: 'Чат задания', source: { kind: 'related_chat', relationKind: 'blocks' } },
      {
        id: 'd4',
        title: 'Чат без связи',
        source: { kind: 'related_chat', relationKind: 'duplicates' },
      },
    ];
    const customTabs: PinnedCardTab[] = [
      {
        id: 'c1',
        title: 'Удалённый реестр',
        source: { kind: 'registry', registryId: REG_B, scope: 'project' },
      },
      {
        id: 'c2',
        title: 'Удалённый список',
        source: { kind: 'saved_view', viewId: VIEW_DEL, scope: 'project' },
      },
      {
        id: 'c3',
        title: 'Живой список',
        source: { kind: 'saved_view', viewId: VIEW_A, scope: 'project' },
      },
      { id: 'c4', title: 'Связанные', source: { kind: 'related_records' } },
    ];
    const relatedTasks: CardTabRelatedTask[] = [
      { id: 't2', number: 12, title: 'Задание', relationKind: 'blocks', direction: 'outgoing' },
    ];

    const resolved = resolveVisibleSourceTabs({
      host,
      defaultTabs,
      customTabs,
      availableRegistryIds: new Set([REG_A]),
      availableSavedViewIds: new Set([VIEW_A]),
      relatedTasks,
    });

    expect(resolved.map((r) => r.runtimeId)).toEqual([
      'pinned:d1',
      'pinned:d3',
      'personal:c3',
      'personal:c4',
    ]);

    const defs = buildSourceTabDefs(resolved);
    expect(defs.map((d) => ({ id: d.id, closable: d.closable }))).toEqual([
      { id: 'pinned:d1', closable: false },
      { id: 'pinned:d3', closable: false },
      { id: 'personal:c3', closable: true },
      { id: 'personal:c4', closable: true },
    ]);
  });

  it('resolveVisibleSourceTabs скрывает недоступные и чужие проектные отчёты по availableReportIds (W16-10)', () => {
    const prev = useAuthStore.getState().user;
    useAuthStore.setState({ user: { modules: ['reports'] } as never });
    try {
      const projectHost: CardTabHostContext = {
        hostKind: 'project',
        recordId: 'proj-1',
        projectId: 'proj-1',
      };
      const customTabs: PinnedCardTab[] = [
        {
          id: 'r1',
          title: 'Свой отчёт',
          source: { kind: 'report', reportId: REG_A, scope: 'project' },
        },
        {
          id: 'r2',
          title: 'Чужой отчёт',
          source: { kind: 'report', reportId: REG_B, scope: 'project' },
        },
      ];
      const resolved = resolveVisibleSourceTabs({
        host: projectHost,
        customTabs,
        availableReportIds: new Set([REG_A]),
      });
      expect(resolved.map((r) => r.runtimeId)).toEqual(['personal:r1']);
    } finally {
      useAuthStore.setState({ user: prev });
    }
  });
});
