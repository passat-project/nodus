// @vitest-environment jsdom
import { StrictMode, createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  defaultHomeDashboardDocument,
  getDashboardWidgets,
  type DashboardWidgetKind,
} from '@nodus/contracts';

import {
  createWidgetTemplate,
  mergeGridLayouts,
  useDashboardEditor,
} from './use-dashboard-editor.js';
import { rectsOverlap } from './grid-layout-engine.js';

const ALL_KINDS: readonly DashboardWidgetKind[] = [
  'kpi',
  'chart',
  'leaderboard',
  'pivot',
  'table',
  'markdown',
  'media',
  'news_feed',
  'absences_today',
  'calendar_today',
  'birthdays',
  'banner',
];

/** Юнит-тесты редактора полотна v2 (#1201, #1466): виджеты, widthMode, Undo/Redo, WCAG. */
describe('useDashboardEditor & helpers (#1201, #1466)', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('createWidgetTemplate строит валидный шаблон для всех типов виджетов в свободной строке', () => {
    const base = getDashboardWidgets(defaultHomeDashboardDocument());
    for (const kind of ALL_KINDS) {
      const created = createWidgetTemplate(kind, base);
      expect(created.kind).toBe(kind);
      expect(created.id).toContain(`w-${kind}-`);
      expect(created.layout.y).toBeGreaterThan(0);
    }
    // Шаблоны Pivot и Table используют только валидные поля схемы `tasks` (#1919).
    const pivot = createWidgetTemplate('pivot', base);
    expect(pivot.kind === 'pivot' && pivot.builderQuery.groupBy?.field).toBe('creatorDepartment');
    const table = createWidgetTemplate('table', base);
    expect(table.kind === 'table' && table.builderQuery.columns).toEqual([
      'title',
      'status',
      'assignee',
      'deadline',
    ]);
  });

  it('mergeGridLayouts ограничивает координаты сетки в v2-документе', () => {
    const doc = defaultHomeDashboardDocument();
    const first = getDashboardWidgets(doc)[0]!;
    const clamped = mergeGridLayouts(doc, [{ i: first.id, x: -5, y: 999, w: 1, h: 99 }]);
    expect(getDashboardWidgets(clamped)[0]!.layout).toEqual({ x: 0, y: 200, w: 2, h: 20 });
  });

  it('поддерживает полный цикл редактирования v2: добавление, widthMode, дублирование, Undo/Redo', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const { result, rerender } = renderHook(
      ({ rev }) => useDashboardEditor('dash-1', serverDoc, rev),
      {
        initialProps: { rev: 2 },
      },
    );

    expect(result.current.isEditing).toBe(false);
    act(() => result.current.enterEdit());
    expect(result.current.isEditing).toBe(true);
    expect(result.current.baseRevision).toBe(2);

    const initialCount = getDashboardWidgets(result.current.draft!).length;
    act(() => result.current.addWidget('media'));
    expect(getDashboardWidgets(result.current.draft!).length).toBe(initialCount + 1);
    const addedId = result.current.selectedId!;
    expect(result.current.selectedWidget?.kind).toBe('media');

    act(() => result.current.setWidthMode('full'));
    expect(result.current.draft!.layoutSettings.widthMode).toBe('full');

    act(() => result.current.undo());
    expect(result.current.draft!.layoutSettings.widthMode).toBe('standard');

    act(() => result.current.redo());
    expect(result.current.draft!.layoutSettings.widthMode).toBe('full');

    rerender({ rev: 3 });
    expect(result.current.hasRemoteUpdate).toBe(true);

    act(() => result.current.removeWidget(addedId));
    expect(getDashboardWidgets(result.current.draft!).some((w) => w.id === addedId)).toBe(false);

    act(() => result.current.finishEdit(4));
    expect(result.current.isEditing).toBe(false);
    expect(result.current.draft).toBeNull();
    expect(result.current.baseRevision).toBe(4);
  });

  it('корректно ведёт стек Undo/Redo под React StrictMode без дублирования шагов', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children);
    const { result } = renderHook(() => useDashboardEditor('dash-1', serverDoc, 1), { wrapper });

    act(() => result.current.enterEdit());
    const initialCount = getDashboardWidgets(result.current.draft!).length;

    act(() => result.current.addWidget('pivot'));
    expect(getDashboardWidgets(result.current.draft!).length).toBe(initialCount + 1);

    act(() => result.current.undo());
    expect(getDashboardWidgets(result.current.draft!).length).toBe(initialCount);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);

    act(() => result.current.redo());
    expect(getDashboardWidgets(result.current.draft!).length).toBe(initialCount + 1);
  });

  it('пресет XL расширяет виджет до 8 колонок (#1555)', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const { result } = renderHook(() => useDashboardEditor('home-xl', serverDoc, 1));
    act(() => result.current.enterEdit());
    const first = getDashboardWidgets(result.current.draft!)[0]!;
    act(() => result.current.resizePreset(first.id, 'xl'));
    expect(
      getDashboardWidgets(result.current.draft!).find((w) => w.id === first.id)?.layout.w,
    ).toBe(8);
  });

  it('resizePreset и moveStep не создают наложений в сетке', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const { result } = renderHook(() => useDashboardEditor('dash-1', serverDoc, 1));
    act(() => result.current.enterEdit());

    const assertNoOverlaps = () => {
      const rects = getDashboardWidgets(result.current.draft!).map((w) => ({
        i: w.id,
        ...w.layout,
      }));
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          expect(rectsOverlap(rects[i]!, rects[j]!)).toBe(false);
        }
      }
    };

    const first = getDashboardWidgets(result.current.draft!)[0]!;
    act(() => result.current.resizePreset(first.id, 'full'));
    assertNoOverlaps();
    act(() => result.current.moveStep(first.id, 'down'));
    assertNoOverlaps();
  });

  it('черновик переживает размонтирование вкладки: restore из sessionStorage, очистка при отмене (#1538)', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const first = renderHook(() => useDashboardEditor('report-1538', serverDoc, 2));
    act(() => first.result.current.enterEdit());
    act(() => first.result.current.addWidget('kpi'));
    expect(first.result.current.dirty).toBe(true);
    // Черновик записан в sessionStorage с привязкой к пользователю при каждом изменении.
    expect(sessionStorage.getItem('nodus-dashboard-draft-v1:anonymous:report-1538')).not.toBeNull();
    first.unmount();

    // Новая гора той же страницы: черновик восстановлен сразу в режим
    // редактирования, dirty=true — «Сохранить» доступна, undo жив.
    const second = renderHook(() => useDashboardEditor('report-1538', serverDoc, 2));
    expect(second.result.current.isEditing).toBe(true);
    expect(second.result.current.dirty).toBe(true);
    expect(getDashboardWidgets(second.result.current.draft!).length).toBe(
      getDashboardWidgets(serverDoc).length + 1,
    );
    act(() => second.result.current.undo());
    expect(getDashboardWidgets(second.result.current.draft!).length).toBe(
      getDashboardWidgets(serverDoc).length,
    );

    // Отмена — черновик очищается из хранилища.
    act(() => second.result.current.cancelEdit());
    expect(second.result.current.isEditing).toBe(false);
    expect(sessionStorage.getItem('nodus-dashboard-draft-v1:anonymous:report-1538')).toBeNull();
  });

  it('сохранение документа снимает черновик из sessionStorage (#1538)', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const hook = renderHook(() => useDashboardEditor('report-1538-save', serverDoc, 2));
    act(() => hook.result.current.enterEdit());
    act(() => hook.result.current.addWidget('kpi'));
    expect(
      sessionStorage.getItem('nodus-dashboard-draft-v1:anonymous:report-1538-save'),
    ).not.toBeNull();
    act(() => hook.result.current.finishEdit(3));
    expect(
      sessionStorage.getItem('nodus-dashboard-draft-v1:anonymous:report-1538-save'),
    ).toBeNull();
  });

  it('переключение dashboardId без перемонтажа изолирует и восстанавливает черновики (#1538)', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const { result, rerender } = renderHook(({ id }) => useDashboardEditor(id, serverDoc, 2), {
      initialProps: { id: 'rep-a' },
    });

    act(() => result.current.enterEdit());
    act(() => result.current.addWidget('kpi'));
    const countA = getDashboardWidgets(result.current.draft!).length;

    // Переключаемся на пустой rep-b — режим правки сбрасывается, но черновик rep-a сохраняется.
    rerender({ id: 'rep-b' });
    expect(result.current.isEditing).toBe(false);
    expect(sessionStorage.getItem('nodus-dashboard-draft-v1:anonymous:rep-a')).not.toBeNull();

    // Возвращаемся на rep-a — его черновик восстанавливается.
    rerender({ id: 'rep-a' });
    expect(result.current.isEditing).toBe(true);
    expect(getDashboardWidgets(result.current.draft!).length).toBe(countA);
  });
});
