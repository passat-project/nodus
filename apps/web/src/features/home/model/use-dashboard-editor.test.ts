// @vitest-environment jsdom
import { StrictMode, createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { defaultHomeDashboardDocument, type DashboardWidgetKind } from '@nodus/contracts';

import {
  createWidgetTemplate,
  mergeGridLayouts,
  useDashboardEditor,
} from './use-dashboard-editor.js';

const ALL_KINDS: readonly DashboardWidgetKind[] = [
  'kpi',
  'chart',
  'leaderboard',
  'news_feed',
  'absences_today',
  'birthdays',
  'quick_links',
  'banner',
];

/** Юнит-тесты модели редактора Главной (#1201): шаблоны, раскладка, Undo/Redo, WCAG-перемещение и remote-ревизия. */
describe('useDashboardEditor & helpers (#1201)', () => {
  it('createWidgetTemplate строит валидный шаблон для каждого из 8 типов виджетов в свободной строке', () => {
    const base = defaultHomeDashboardDocument().widgets;
    for (const kind of ALL_KINDS) {
      const created = createWidgetTemplate(kind, base);
      expect(created.kind).toBe(kind);
      expect(created.id).toContain(`w-${kind}-`);
      expect(created.layout.y).toBeGreaterThan(0);
    }
  });

  it('mergeGridLayouts ограничивает координаты сетки и сохраняет ссылку, если ничего не поменялось', () => {
    const doc = defaultHomeDashboardDocument();
    const first = doc.widgets[0]!;
    const unchanged = mergeGridLayouts(doc, [{ i: first.id, ...first.layout }]);
    expect(unchanged).toBe(doc);

    const clamped = mergeGridLayouts(doc, [{ i: first.id, x: -5, y: 999, w: 1, h: 99 }]);
    expect(clamped).not.toBe(doc);
    expect(clamped.widgets[0]!.layout).toEqual({ x: 0, y: 200, w: 2, h: 20 });
  });

  it('поддерживает полный цикл редактирования: добавление, правка, дублирование, ресайз, шаг, Undo/Redo, удаление', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const { result, rerender } = renderHook(({ rev }) => useDashboardEditor(serverDoc, rev), {
      initialProps: { rev: 2 },
    });

    expect(result.current.isEditing).toBe(false);
    act(() => result.current.enterEdit());
    expect(result.current.isEditing).toBe(true);
    expect(result.current.baseRevision).toBe(2);

    const initialCount = result.current.draft!.widgets.length;
    act(() => result.current.addWidget('banner'));
    expect(result.current.draft!.widgets.length).toBe(initialCount + 1);
    const addedId = result.current.selectedId!;
    expect(result.current.selectedWidget?.kind).toBe('banner');

    // Редактирование заголовка и дублирование
    act(() => {
      const current = result.current.selectedWidget!;
      result.current.updateWidget(current.id, { ...current, title: 'Объявление 2026' });
    });
    expect(result.current.selectedWidget?.title).toBe('Объявление 2026');

    act(() => result.current.duplicateWidget(addedId));
    expect(result.current.draft!.widgets.length).toBe(initialCount + 2);

    // Быстрый ресайз и клавиатурный сдвиг (WCAG 2.5.7)
    act(() => result.current.resizePreset(addedId, 'md'));
    expect(result.current.draft!.widgets.find((w) => w.id === addedId)?.layout.w).toBe(4);
    const prevY = result.current.draft!.widgets.find((w) => w.id === addedId)!.layout.y;
    act(() => result.current.moveStep(addedId, 'down'));
    expect(result.current.draft!.widgets.find((w) => w.id === addedId)?.layout.y).toBe(prevY + 2);

    // Отмена (Undo) и возврат (Redo)
    expect(result.current.canUndo).toBe(true);
    act(() => result.current.undo());
    expect(result.current.draft!.widgets.find((w) => w.id === addedId)?.layout.y).toBe(prevY);
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.redo());
    expect(result.current.draft!.widgets.find((w) => w.id === addedId)?.layout.y).toBe(prevY + 2);

    // Чужое обновление ревизии по WS не затирает черновик, а выставляет hasRemoteUpdate
    rerender({ rev: 3 });
    expect(result.current.hasRemoteUpdate).toBe(true);
    expect(result.current.draft!.widgets.length).toBe(initialCount + 2);

    // Удаление и завершение редактирования
    act(() => result.current.removeWidget(addedId));
    expect(result.current.draft!.widgets.some((w) => w.id === addedId)).toBe(false);

    act(() => result.current.finishEdit(4));
    expect(result.current.isEditing).toBe(false);
    expect(result.current.draft).toBeNull();
    expect(result.current.baseRevision).toBe(4);
  });

  it('корректно ведёт стек Undo/Redo под React StrictMode без дублирования шагов (#1201)', () => {
    const serverDoc = defaultHomeDashboardDocument();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children);
    const { result } = renderHook(() => useDashboardEditor(serverDoc, 1), { wrapper });

    act(() => result.current.enterEdit());
    const initialCount = result.current.draft!.widgets.length;

    act(() => result.current.addWidget('banner'));
    expect(result.current.draft!.widgets.length).toBe(initialCount + 1);

    // Один Undo под StrictMode обязан сразу откатить добавленный виджет (без дублей в past).
    act(() => result.current.undo());
    expect(result.current.draft!.widgets.length).toBe(initialCount);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);

    // Один Redo обязан вернуть виджет обратно.
    act(() => result.current.redo());
    expect(result.current.draft!.widgets.length).toBe(initialCount + 1);
    expect(result.current.canRedo).toBe(false);
  });
});
