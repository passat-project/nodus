import { describe, expect, it, vi } from 'vitest';
import type {
  WorkflowDraftDocument,
  WorkflowLayout,
  WorkflowStartBranchDraft,
} from '@nodus/contracts';
import { START_BRANCH_LIMITS } from '@nodus/contracts';

import { frozenLayout, isLayoutComplete } from '../../../shared/flow/route-resolve.js';
import { adoptSavedLayout, freezeLayout, persistedLayout } from './route-doc-layout.js';
import { removeElements } from './route-doc-ops.js';
import {
  addStartBranch,
  createStartBranchOps,
  moveStartBranch,
  patchStartBranch,
  reconnectStartBranch,
  removeStartBranch,
  setStartBranchCurve,
  setStartBranchLabelT,
  setStartBranchWaypoints,
  setStartPosition,
} from './route-doc-start-branches.js';

/** Идентификатор начального статуса в тестовом маршруте. */
const S1 = '00000000-0000-4000-8000-000000000001';
/** Идентификатор рабочего статуса в тестовом маршруте. */
const S2 = '00000000-0000-4000-8000-000000000002';

/** Собирает фикстуру статуса маршрута с заданным именем. */
const makeStage = (id: string, name: string, isInitial = false) => ({
  id,
  code: null,
  name,
  color: 'neutral' as const,
  systemState: 'active' as const,
  outcome: null,
  resultIssued: false,
  isInitial,
  sortOrder: 0,
});

/** Собирает фикстуру условной ветки старта в общей форме. */
const makeBranch = (id: string, name: string, toStageId = S2): WorkflowStartBranchDraft => ({
  id,
  name,
  toStageId,
  condition: { kind: 'literal', value: true },
  formMode: 'shared',
  form: null,
});

/** Собирает черновик документа маршрута с двумя статусами. */
const makeDoc = (
  startBranches?: WorkflowStartBranchDraft[],
  layout?: WorkflowLayout,
): WorkflowDraftDocument => ({
  stages: [makeStage(S1, 'Новая', true), makeStage(S2, 'В работе')],
  transitions: [],
  ...(startBranches ? { startBranches } : {}),
  ...(layout ? { layout } : {}),
});

describe('route-doc-start-branches: операции над ветками старта', () => {
  it('addStartBranch: создаёт ветку, ставит targetHandle, уникализирует дубли и соблюдает лимит 10', () => {
    const base = makeDoc();
    expect(addStartBranch(base, 'missing-stage')).toBeNull();

    const first = addStartBranch(base, S2, 'l1')!;
    expect(first.doc.startBranches).toHaveLength(1);
    expect(first.doc.startBranches![0]).toMatchObject({
      id: first.id,
      name: 'В работе',
      toStageId: S2,
      condition: { kind: 'literal', value: true },
      formMode: 'shared',
      form: null,
    });
    expect(first.doc.layout?.startBranches?.[first.id]).toEqual({ targetHandle: 'l1' });

    const second = addStartBranch(first.doc, S2)!;
    expect(second.doc.startBranches![1]!.name).toBe('В работе 2');

    const longName = 'А'.repeat(START_BRANCH_LIMITS.name);
    const longDoc: WorkflowDraftDocument = {
      stages: [makeStage(S1, longName, true)],
      transitions: [],
      startBranches: [makeBranch('b1', longName, S1)],
    };
    const longSecond = addStartBranch(longDoc, S1)!;
    expect(longSecond.doc.startBranches![1]!.name.length).toBeLessThanOrEqual(
      START_BRANCH_LIMITS.name,
    );
    expect(longSecond.doc.startBranches![1]!.name.endsWith(' 2')).toBe(true);

    const fullDoc = makeDoc(
      Array.from({ length: START_BRANCH_LIMITS.maxBranches }, (_, i) =>
        makeBranch(`b${i}`, `Ветка ${i}`),
      ),
    );
    expect(addStartBranch(fullDoc, S2)).toBeNull();
  });

  it('patchStartBranch и removeStartBranch: обновляет ветку и очищает раскладку при удалении', () => {
    const doc = makeDoc([makeBranch('b1', 'Первая'), makeBranch('b2', 'Вторая')], {
      stages: {},
      transitions: {},
      startBranches: { b1: { targetHandle: 't2' }, b2: { labelT: 0.4 } },
    });
    const patched = patchStartBranch(doc, 'b1', {
      name: 'Срочная',
      formMode: 'custom',
      form: { fields: [], chips: [] },
    });
    expect(patched.startBranches![0]).toMatchObject({ name: 'Срочная', formMode: 'custom' });
    expect(patched.startBranches![1]!.name).toBe('Вторая');

    const removed = removeStartBranch(patched, 'b1');
    expect(removed.startBranches!.map((b) => b.id)).toEqual(['b2']);
    expect(removed.layout?.startBranches?.b1).toBeUndefined();
    expect(removed.layout?.startBranches?.b2).toEqual({ labelT: 0.4 });
  });

  it('moveStartBranch: сдвигает приоритет и возвращает null на границах', () => {
    const doc = makeDoc([
      makeBranch('b1', 'Один'),
      makeBranch('b2', 'Два'),
      makeBranch('b3', 'Три'),
    ]);
    expect(moveStartBranch(doc, 'missing', 1)).toBeNull();
    expect(moveStartBranch(doc, 'b1', -1)).toBeNull();
    expect(moveStartBranch(doc, 'b1', 3)).toBeNull();
    expect(moveStartBranch(doc, 'b1', 0)).toBeNull();

    const moved = moveStartBranch(doc, 'b1', 2)!;
    expect(moved.startBranches!.map((b) => b.id)).toEqual(['b2', 'b3', 'b1']);
  });

  it('reconnectStartBranch: меняет цель и порт, сбрасывая shift и waypoints', () => {
    const doc = makeDoc([makeBranch('b1', 'Ветка', S2)], {
      stages: {},
      transitions: {},
      startBranches: {
        b1: { targetHandle: 't1', shift: 24, waypoints: [{ x: 10, y: 20 }], labelT: 0.3 },
      },
    });
    expect(reconnectStartBranch(doc, 'missing', S1)).toBeNull();
    expect(reconnectStartBranch(doc, 'b1', 'missing')).toBeNull();

    const next = reconnectStartBranch(doc, 'b1', S1, 'l2')!;
    expect(next.startBranches![0]!.toStageId).toBe(S1);
    expect(next.layout?.startBranches?.b1).toEqual({ targetHandle: 'l2', labelT: 0.3 });
  });

  it('setStartPosition, labelT, waypoints и curve обновляют геометрию веток старта', () => {
    const doc = makeDoc([makeBranch('b1', 'Ветка')], {
      stages: {},
      transitions: {},
      startBranches: { b1: { offset: 48, shift: 12 } },
    });
    const positioned = setStartPosition(doc, { x: 10.6, y: -4.2 });
    expect(positioned.layout?.start).toEqual({ x: 11, y: -4 });

    expect(setStartBranchLabelT(doc, 'b1', 1.5).layout?.startBranches?.b1?.labelT).toBe(1);
    expect(setStartBranchLabelT(doc, 'b1', -0.4).layout?.startBranches?.b1?.labelT).toBe(0);
    expect(setStartBranchLabelT(doc, 'b1', 0.33333).layout?.startBranches?.b1?.labelT).toBe(0.333);

    const pts = Array.from({ length: 25 }, (_, i) => ({ x: i + 0.4, y: i * 2 + 0.6 }));
    const withWp = setStartBranchWaypoints(doc, 'b1', pts);
    expect(withWp.layout?.startBranches?.b1?.waypoints).toHaveLength(20);
    expect(withWp.layout?.startBranches?.b1?.waypoints![0]).toEqual({ x: 0, y: 1 });
    expect(
      setStartBranchWaypoints(withWp, 'b1', []).layout?.startBranches?.b1?.waypoints,
    ).toBeUndefined();
    expect(setStartBranchWaypoints(withWp, 'b1', null).layout?.startBranches?.b1).toEqual({});

    const curved = setStartBranchCurve(doc, 'b1', 'bezier');
    expect(curved.layout?.startBranches?.b1?.curve).toBe('bezier');
    expect(
      setStartBranchCurve(curved, 'b1', 'orthogonal').layout?.startBranches?.b1?.curve,
    ).toBeUndefined();
  });

  it('createStartBranchOps: оборачивает операции, выделение и coalesce для имени', () => {
    let current = makeDoc();
    const commitDoc = vi.fn((next: WorkflowDraftDocument | null) => {
      if (next) current = next;
    });
    const dropSelectionOf = vi.fn((ids: ReadonlySet<string>) =>
      ids.has('b1') ? null : { kind: 'start' as const, id: 'start' },
    );
    const ops = createStartBranchOps({
      getDocument: () => current,
      commitDoc,
      dropSelectionOf,
    });

    const id = ops.addStartBranch(S2, 'l2')!;
    expect(id).toBeTruthy();
    expect(commitDoc).toHaveBeenLastCalledWith(expect.any(Object), {
      selection: { kind: 'start_branch', id },
      freshId: id,
    });

    ops.patchStartBranch(id, { name: 'Новое имя' });
    expect(commitDoc).toHaveBeenLastCalledWith(expect.any(Object), undefined, `branch-name:${id}`);

    ops.moveStartBranch(id, 0);
    ops.reconnectStartBranch(id, S1, 't2');
    ops.setStartPosition({ x: 5, y: 6 });
    ops.setStartBranchLabelT(id, 0.5);
    ops.setStartBranchWaypoints(id, [{ x: 1, y: 2 }]);
    ops.setStartBranchCurve(id, 'bezier');
    ops.removeStartBranch(id);
    expect(current.startBranches).toHaveLength(0);
  });
});

describe('startBranches в route-doc-layout, route-doc-ops и route-resolve', () => {
  it('freezeLayout, persistedLayout, adoptSavedLayout и removeElements корректно работают со startBranches', () => {
    const prev = makeDoc([makeBranch('b1', 'Ветка 1', S2)], {
      stages: { [S1]: { x: 0, y: 0 }, [S2]: { x: 400, y: 0 } },
      transitions: {},
      start: { x: -200, y: 10 },
      startBranches: { b1: { targetHandle: 'l2', offset: 32, waypoints: [{ x: 1, y: 2 }] } },
    });
    const renamed: WorkflowDraftDocument = {
      ...prev,
      startBranches: [{ ...prev.startBranches![0]!, name: 'Новое' }],
      layout: { ...prev.layout!, startBranches: {} },
    };
    const frozenSame = freezeLayout(prev, renamed);
    expect(frozenSame.layout?.start).toEqual({ x: -200, y: 10 });
    expect(frozenSame.layout?.startBranches?.b1).toMatchObject({
      targetHandle: 'l2',
      offset: 32,
      waypoints: [{ x: 1, y: 2 }],
    });
    expect(frozenSame.layout?.startBranches?.b1?.labelT).toBeTypeOf('number');

    const reconnected: WorkflowDraftDocument = {
      ...prev,
      startBranches: [{ ...prev.startBranches![0]!, toStageId: S1 }],
      layout: { ...prev.layout!, startBranches: {} },
    };
    const frozenReconnected = freezeLayout(prev, reconnected);
    expect(frozenReconnected.layout?.startBranches?.b1?.targetHandle).toBeUndefined();
    expect(frozenReconnected.layout?.startBranches?.b1?.waypoints).toBeUndefined();
    expect(frozenReconnected.layout?.startBranches?.b1?.labelT).toBeTypeOf('number');

    const draft = addStartBranch(prev, S2)!.doc;
    const saved = persistedLayout(draft, prev);
    expect(saved.start).toEqual({ x: -200, y: 10 });
    expect(Object.keys(saved.startBranches ?? {})).toEqual(['b1']);

    const adopted = adoptSavedLayout(
      { stages: {}, transitions: {}, startBranches: { b1: { labelT: 0.9 } } },
      { stages: {}, transitions: {}, startBranches: { b1: { labelT: 0.4 } } },
      {
        stages: {},
        transitions: {},
        start: { x: 10, y: 20 },
        startBranches: { b1: { labelT: 0.2 } },
      },
    );
    expect(adopted.start).toEqual({ x: 10, y: 20 });
    expect(adopted.startBranches?.b1).toEqual({ labelT: 0.9 });

    const cleared = removeElements(draft, [], [], ['b1']);
    expect(cleared.startBranches).toHaveLength(1);
    expect(removeElements(cleared, [S2], []).startBranches).toHaveLength(0);
  });

  it('frozenLayout и isLayoutComplete учитывают startBranches', () => {
    const doc = makeDoc([makeBranch('b1', 'Срочно', S2), makeBranch('b2', '   ', S2)]);
    expect(isLayoutComplete(doc)).toBe(false);

    const locked = { ...doc, layout: frozenLayout(doc) };
    expect(locked.layout.startBranches?.b1?.targetHandle).toBeDefined();
    expect(locked.layout.startBranches?.b1?.labelT).toBeDefined();
    expect(locked.layout.startBranches?.b2?.targetHandle).toBeDefined();
    expect(locked.layout.startBranches?.b2?.labelT).toBeUndefined();
    expect(isLayoutComplete(locked)).toBe(true);
  });
});
