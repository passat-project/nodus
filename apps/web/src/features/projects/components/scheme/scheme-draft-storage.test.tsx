// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectSchemeStructureKey,
  type ProcessType,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import { defaultCardForType } from './scheme-graph-helpers.js';
import {
  clearSchemeDraft,
  persistSchemeDraft,
  readSchemeDraft,
  schemeDraftKey,
} from './scheme-draft-storage.js';
import { useProjectTypeSchemeDraft } from './use-scheme-layout-autosave.js';

vi.mock('../../api/project-scheme.js', () => ({
  projectSchemeKeys: { instance: (id: string) => ['projects', id, 'scheme'] as const },
  saveProjectTypeSchemeLayout: vi
    .fn()
    .mockResolvedValue({ scheme: { areas: [], cards: [], edges: [], milestones: [] } }),
}));

const TYPE_ID = '00000000-0000-4000-8000-000000000777';
const TASK_TYPE = { id: '00000000-0000-4000-8000-000000000001', name: 'КЖ' } as ProcessType;

const baseScheme = (): ProjectSchemeDocument => ({
  areas: [],
  cards: [],
  edges: [],
  milestones: [],
});

const schemeWithOneCard = (): ProjectSchemeDocument => ({
  areas: [],
  cards: [
    { ...defaultCardForType({ areaId: null, taskType: TASK_TYPE, existingCount: 0 }), id: 'c-new' },
  ],
  edges: [],
  milestones: [],
});

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('scheme-draft-storage и выживание черновика при suspended/перемонтировании', () => {
  it('сохраняет, валидирует и очищает черновик по baseStructureKey', () => {
    const server = baseScheme();
    const baseKey = projectSchemeStructureKey(server);
    const edited = schemeWithOneCard();

    persistSchemeDraft(TYPE_ID, edited, baseKey);
    expect(readSchemeDraft(TYPE_ID, baseKey)).toEqual(edited);
    // Устаревший baseStructureKey отбрасывается.
    expect(readSchemeDraft(TYPE_ID, 'other-base-key')).toBeNull();
    // Битый JSON в localStorage не роняет чтение.
    localStorage.setItem(schemeDraftKey(TYPE_ID), '{broken');
    expect(readSchemeDraft(TYPE_ID, baseKey)).toBeNull();

    persistSchemeDraft(TYPE_ID, edited, baseKey);
    clearSchemeDraft(TYPE_ID);
    expect(readSchemeDraft(TYPE_ID, baseKey)).toBeNull();
  });

  it('useProjectTypeSchemeDraft сохраняет неопубликованную правку при размонтировании (открытие слайдера типа задачи) и очищает при публикации/сбросе', () => {
    const server = baseScheme();
    const wrapper = makeWrapper();

    // 1. Пользователь добавил карточку, НЕ опубликовал, и открыл слайдер типа задачи (unmount).
    const first = renderHook(
      () =>
        useProjectTypeSchemeDraft({
          typeId: TYPE_ID,
          rawScheme: server,
          readOnly: false,
          onResetUi: vi.fn(),
        }),
      { wrapper },
    );
    act(() => {
      first.result.current.setDraft(schemeWithOneCard());
    });
    expect(first.result.current.dirty).toBe(true);
    first.unmount();

    // 2. Пользователь закрыл слайдер (remount с тем же серверным rawScheme) — правка на месте!
    const second = renderHook(
      () =>
        useProjectTypeSchemeDraft({
          typeId: TYPE_ID,
          rawScheme: server,
          readOnly: false,
          onResetUi: vi.fn(),
        }),
      { wrapper },
    );
    expect(second.result.current.dirty).toBe(true);
    expect(second.result.current.draft.cards.map((c) => c.id)).toEqual(['c-new']);

    // 3. Сброс (discardDraft) очищает черновик в localStorage.
    act(() => {
      second.result.current.discardDraft();
    });
    expect(second.result.current.dirty).toBe(false);
    second.unmount();

    const third = renderHook(
      () =>
        useProjectTypeSchemeDraft({
          typeId: TYPE_ID,
          rawScheme: server,
          readOnly: false,
          onResetUi: vi.fn(),
        }),
      { wrapper },
    );
    expect(third.result.current.dirty).toBe(false);
    expect(third.result.current.draft.cards).toHaveLength(0);
  });
});
