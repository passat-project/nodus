import { describe, expect, it, vi } from 'vitest';
import type { WorkflowProblem } from '@nodus/contracts';

import { computeNewStagePosition, navigateToRouteProblem } from './route-editor-helpers.js';

/** Юнит-тесты хелперов навигации по проблемам и расчёта позиции нового статуса (#1808). */

describe('route-editor-helpers: позиция нового статуса и навигация по проблемам', () => {
  it('computeNewStagePosition сдвигает новый статус вниз, если центр уже занят', () => {
    const rect = { left: 0, top: 0, width: 1000, height: 600 } as DOMRect;
    const identity = (p: { x: number; y: number }) => p;
    const first = computeNewStagePosition({
      rect,
      panelOpen: true,
      taken: [],
      screenToFlowPosition: identity,
    });
    const shifted = computeNewStagePosition({
      rect,
      panelOpen: false,
      taken: [
        computeNewStagePosition({
          rect,
          panelOpen: false,
          taken: [],
          screenToFlowPosition: identity,
        }),
      ],
      screenToFlowPosition: identity,
    });
    expect(first.x).toBeGreaterThan(0);
    expect(shifted.y).toBeGreaterThan(first.y);
  });

  it('navigateToRouteProblem открывает форму ветки, правило и выделяет элементы схемы', () => {
    const onOpenForm = vi.fn();
    const onOpenRoute = vi.fn();
    const onOpenRule = vi.fn();
    const onSelect = vi.fn();
    const onClearOverlaySelection = vi.fn();
    const call = (problem: Partial<WorkflowProblem>, hasForm = true) =>
      navigateToRouteProblem({
        problem: { code: 'formula_invalid', severity: 'error', ...problem } as WorkflowProblem,
        hasForm,
        onOpenForm,
        onOpenRoute,
        onOpenRule,
        onSelect,
        onClearOverlaySelection,
      });

    call({ creationField: 'title', branchId: 'b1' });
    expect(onOpenForm).toHaveBeenLastCalledWith('title', 'b1');

    call({ creationField: 'deadline' });
    expect(onOpenForm).toHaveBeenLastCalledWith('deadline');

    call({ code: 'start_branch_form_missing', branchId: 'b2' });
    expect(onOpenForm).toHaveBeenLastCalledWith(undefined, 'b2');

    call({ ruleId: 'r1' });
    expect(onOpenRule).toHaveBeenLastCalledWith('r1');

    call({ branchId: 'b3' });
    expect(onOpenRoute).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'start_branch', id: 'b3' });

    call({ actionId: 'a1' }, false);
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'action', id: 'a1' });

    call({ transitionId: 't1' }, false);
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'transition', id: 't1' });

    call({ stageId: 's1' }, false);
    expect(onSelect).toHaveBeenLastCalledWith({ kind: 'stage', id: 's1' });
    expect(onClearOverlaySelection).toHaveBeenCalledTimes(8);
  });
});
