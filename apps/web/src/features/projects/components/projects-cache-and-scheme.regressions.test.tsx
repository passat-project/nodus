// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DIRECTORY_EVENTS,
  PROJECT_EVENTS,
  RESOURCE_EVENTS,
  type ProjectSchemeDocument,
  type ProjectType,
} from '@nodus/contracts';

import { projectsKeys } from '../../../shared/api/projects-list.js';
import { calendarKeys } from '../../../shared/calendar/calendar-keys.js';
import { pushDirectoryKeys } from '../../../shared/socket/directory-invalidation.js';
import { pushNodeKindKeys } from '../../../shared/socket/node-kinds-invalidation.js';
import { pushResourceKeys } from '../../../shared/socket/resources-invalidation.js';
import {
  invalidateAfterReconnect,
  invalidateAfterRoleAccessChanged,
} from '../../../shared/socket/socket-data-listeners.js';
import { projectTypeRolesKeys } from '../api/project-type-roles.js';
import {
  buildCompositionShortIdMap,
  previewToCompositionInput,
} from './composition/composition-submit.js';
import { defaultCardForType } from './scheme/scheme-graph-helpers.js';
import {
  patchProjectTypeSchemeInCache,
  useProjectTypeSchemeDraft,
  useSchemeLayoutAutosave,
} from './scheme/use-scheme-layout-autosave.js';

const mockApi = vi.fn();
vi.mock('../../../shared/api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../shared/api-client.js')>();
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

/** Создаёт тестовый `QueryClient` и обёртку провайдера. */
function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

/** Базовый документ схемы (валидный по zod-схеме) для тестов автосохранения и конфликта. */
function makeScheme(x = 10, cardTitle = 'Работа 1'): ProjectSchemeDocument {
  const card = defaultCardForType({
    areaId: null,
    taskType: { id: '00000000-0000-4000-8000-000000000001', name: cardTitle } as never,
    existingCount: 0,
  });
  return {
    areas: [],
    cards: [{ ...card, id: 'card-1', position: { x, y: 20 } }],
    edges: [],
    milestones: [],
  };
}

describe('Projects & Realtime Web regressions', () => {
  afterEach(() => {
    vi.useRealTimers();
    mockApi.mockReset();
  });

  it('buildCompositionShortIdMap стабильно маппит длинные preview.tempId в короткие f1/f2 и обратно', () => {
    const preview = [
      {
        tempId: 'root/tn_alpha:opt_1',
        treeNodeId: 'tn_alpha',
        kindId: 'k1',
        name: 'Раздел А',
        customFields: {},
        alreadyExists: false,
      },
      {
        tempId: 'root/tn_beta:opt_2',
        parentTempId: 'root/tn_alpha:opt_1',
        treeNodeId: 'tn_beta',
        kindId: 'k2',
        name: 'Подраздел Б',
        customFields: {},
        alreadyExists: false,
      },
    ];
    const { toShort, toLong } = buildCompositionShortIdMap(preview as never);
    expect(toShort.get('root/tn_alpha:opt_1')).toBe('f1');
    expect(toShort.get('root/tn_beta:opt_2')).toBe('f2');
    expect(toLong.get('f1')).toBe('root/tn_alpha:opt_1');
    expect(toLong.get('f2')).toBe('root/tn_beta:opt_2');

    const input = previewToCompositionInput(preview as never);
    expect(input.folders[0]!.tempId).toBe('f1');
    expect(input.folders[1]!.parentTempId).toBe('f1');
  });

  it('projectTypeRolesKeys изолированы от projectsKeys.types и не ломают патчинг кэша типов', () => {
    const { qc } = makeWrapper();
    const typeRow = {
      id: 'type-1',
      name: 'Тип 1',
      scheme: makeScheme(10),
    } as unknown as ProjectType;
    qc.setQueryData(projectsKeys.types(false), [typeRow]);
    qc.setQueryData(projectsKeys.types(true), [typeRow]);
    // Заселяем объект `usage` и массив `roles` — они не должны затрагиваться патчингом типов.
    qc.setQueryData(projectTypeRolesKeys.usage('type-1', 'role-1'), { usedInSchemes: 2 });
    qc.setQueryData(projectTypeRolesKeys.list('type-1'), [
      { id: 'role-1', source: { kind: 'user' } },
    ]);

    const updatedScheme = makeScheme(99);
    expect(() => patchProjectTypeSchemeInCache(qc, 'type-1', updatedScheme)).not.toThrow();
    expect(qc.getQueryData<ProjectType[]>(projectsKeys.types(false))?.[0]?.scheme).toEqual(
      updatedScheme,
    );
    expect(qc.getQueryData<ProjectType[]>(projectsKeys.types(true))?.[0]?.scheme).toEqual(
      updatedScheme,
    );
    expect(qc.getQueryData(projectTypeRolesKeys.usage('type-1', 'role-1'))).toEqual({
      usedInSchemes: 2,
    });
    expect(qc.getQueryData(projectTypeRolesKeys.list('type-1'))).toEqual([
      { id: 'role-1', source: { kind: 'user' } },
    ]);
  });

  it('WS-инвалидаторы и reconnect/role_access_changed сбрасывают типы, роли, проекты, ресурсы и дни рождения', () => {
    const pushed: unknown[][] = [];
    const batcher = { push: (key: readonly unknown[]) => pushed.push([...key]) };
    const { qc } = makeWrapper();
    const invSpy = vi.spyOn(qc, 'invalidateQueries');

    pushNodeKindKeys(batcher as never, qc, PROJECT_EVENTS.TYPE_COPIED);
    expect(pushed).toContainEqual([...projectsKeys.typesAll()]);
    expect(pushed).toContainEqual([...projectsKeys.typeRolesAll()]);

    pushed.length = 0;
    pushResourceKeys(batcher as never, RESOURCE_EVENTS.TYPE_CHANGED);
    expect(pushed).toContainEqual([...calendarKeys.resourcesRoot()]);
    expect(pushed).toContainEqual([...calendarKeys.bookingsRoot()]);
    expect(pushed).toContainEqual([...calendarKeys.bookingDetailRoot()]);
    expect(pushed).toContainEqual([...calendarKeys.availabilityRoot()]);

    pushed.length = 0;
    pushDirectoryKeys(batcher as never, DIRECTORY_EVENTS.USER_UPDATED);
    expect(pushed).toContainEqual([...calendarKeys.birthdaysRoot()]);

    invalidateAfterReconnect(qc);
    expect(invSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: projectsKeys.all, refetchType: 'active' }),
    );
    expect(invSpy).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: calendarKeys.all, refetchType: 'active' }),
    );
    expect(invSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: projectsKeys.counters() }),
    );

    invSpy.mockClear();
    invalidateAfterRoleAccessChanged(qc);
    expect(invSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: calendarKeys.all }));
  });

  it('useSchemeLayoutAutosave отменяет устаревший PUT по cancelPending и при переходе enabled: true -> false, а useProjectTypeSchemeDraft фиксирует внешний конфликт без сдвига baseline', async () => {
    vi.useFakeTimers();
    let resolveSave!: (v: { scheme: ProjectSchemeDocument }) => void;
    let capturedSignal: AbortSignal | undefined;
    const save = vi.fn(
      (_patch: unknown, signal?: AbortSignal) =>
        new Promise<{ scheme: ProjectSchemeDocument }>((res) => {
          capturedSignal = signal;
          resolveSave = res;
        }),
    );
    const onSaved = vi.fn();

    const base = makeScheme(10);
    const moved = makeScheme(80);
    const { result, rerender: rerenderAutosave } = renderHook(
      ({ enabled }) =>
        useSchemeLayoutAutosave({
          scopeKey: 'type:t1',
          enabled,
          draft: moved,
          baseline: base,
          save,
          onSaved,
        }),
      { initialProps: { enabled: true } },
    );

    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(save).toHaveBeenCalledTimes(1);

    // Отменяем in-flight layout до прихода ответа (например, нажата публикация).
    act(() => {
      result.current.cancelPending();
    });
    expect(capturedSignal?.aborted).toBe(true);
    await act(async () => {
      resolveSave({ scheme: moved });
    });
    expect(onSaved).not.toHaveBeenCalled();

    // При выключении enabled во время in-flight PUT запрос также отменяется и onSaved не вызывается.
    const moved2 = makeScheme(120);
    const save2 = vi.fn(
      (_patch: unknown, signal?: AbortSignal) =>
        new Promise<{ scheme: ProjectSchemeDocument }>((res) => {
          capturedSignal = signal;
          resolveSave = res;
        }),
    );
    const { rerender: rerenderEnabled } = renderHook(
      ({ enabled }) =>
        useSchemeLayoutAutosave({
          scopeKey: 'type:t2',
          enabled,
          draft: moved2,
          baseline: base,
          save: save2,
          onSaved,
        }),
      { initialProps: { enabled: true } },
    );
    act(() => {
      vi.advanceTimersByTime(650);
    });
    expect(save2).toHaveBeenCalledTimes(1);
    rerenderEnabled({ enabled: false });
    expect(capturedSignal?.aborted).toBe(true);
    await act(async () => {
      resolveSave({ scheme: moved2 });
    });
    expect(onSaved).not.toHaveBeenCalled();
    void rerenderAutosave;

    // Внешнее обновление схемы при грязном черновике выставляет hasExternalConflict и не сдвигает savedBaseline.
    const { wrapper } = makeWrapper();
    const s1 = makeScheme(10, 'Работа 1');
    const s2: ProjectSchemeDocument = {
      ...s1,
      milestones: [{ transitionId: '00000000-0000-4000-8000-000000000099', autoApply: true }],
    };
    const { result: draftHook, rerender } = renderHook(
      ({ rawScheme }) =>
        useProjectTypeSchemeDraft({
          typeId: 't-conflict',
          rawScheme,
          readOnly: false,
          onResetUi: vi.fn(),
        }),
      { initialProps: { rawScheme: s1 }, wrapper },
    );

    act(() => {
      draftHook.current.setDraft({
        ...s1,
        milestones: [{ transitionId: '00000000-0000-4000-8000-000000000088', autoApply: true }],
      });
    });
    expect(draftHook.current.dirty).toBe(true);

    rerender({ rawScheme: s2 });
    expect(draftHook.current.hasExternalConflict).toBe(true);
    expect(draftHook.current.savedBaseline).toEqual(s1);
  });
});
