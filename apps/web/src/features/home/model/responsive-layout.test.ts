import { describe, expect, it } from 'vitest';
import { defaultHomeDashboardDocument, type DashboardWidget } from '@nodus/contracts';

import {
  buildCompactWidgets,
  DASHBOARD_COMPACT_MAX_PX,
  DASHBOARD_DUAL_MIN_PX,
  DASHBOARD_STACK_MAX_PX,
  groupWidgetsIntoBands,
  resolveDashboardLayoutMode,
  sortWidgetsReadingOrder,
  splitWidgetsIntoDualColumns,
} from './responsive-layout.js';

/** Фабрика баннера с заданной геометрией для тестов группировки секций. */
function banner(id: string, x: number, y: number, w: number, h: number): DashboardWidget {
  return {
    id,
    kind: 'banner',
    title: id,
    layout: { x, y, w, h },
    body: 'Текст',
    tone: 'chart-1',
  };
}

/** Юнит-тесты адаптивной раскладки дашборда на узких и ультрашироких экранах (#1201). */
describe('responsive-layout (#1201)', () => {
  it('делит системный пресет Главной на 2 почти равных крыла: KPI+графики слева, новости+люди справа', () => {
    const doc = defaultHomeDashboardDocument();
    const bands = groupWidgetsIntoBands(doc.widgets);
    expect(bands.length).toBeGreaterThanOrEqual(4);

    const dual = splitWidgetsIntoDualColumns(doc.widgets);
    expect(dual).not.toBeNull();
    expect(dual!.left.length).toBeGreaterThanOrEqual(5);
    expect(dual!.right.length).toBeGreaterThanOrEqual(3);
    // Оба крыла начинаются с y = 0 и выровнены по нижней кромке (13 и 13 строк).
    expect(Math.min(...dual!.left.map((item) => item.y))).toBe(0);
    expect(Math.min(...dual!.right.map((item) => item.y))).toBe(0);
    expect(dual!.leftRows).toBe(dual!.rightRows);
    // KPI в верхнем ряду левого крыла сохраняют компактную высоту h = 3 (не растягиваются).
    expect(dual!.left.find((item) => item.widget.kind === 'kpi')?.h).toBe(3);
    // Все виджеты документа сохранены без потерь и дубликатов.
    const totalIds = new Set([...dual!.left, ...dual!.right].map((item) => item.widget.id));
    expect(totalIds.size).toBe(doc.widgets.length);
  });

  it('объединяет вертикально перекрывающиеся виджеты в одну неделимую секцию', () => {
    const widgets = [
      banner('tall-left', 0, 0, 6, 10),
      banner('top-right', 6, 0, 6, 5),
      banner('bottom-right', 6, 5, 6, 5),
      banner('footer', 0, 10, 12, 6),
    ];
    const bands = groupWidgetsIntoBands(widgets);
    expect(bands).toHaveLength(2);
    expect(bands[0]!.widgets.map((w) => w.id)).toEqual(['tall-left', 'top-right', 'bottom-right']);
    expect(bands[0]!.height).toBe(10);
    expect(bands[1]!.height).toBe(6);

    const dual = splitWidgetsIntoDualColumns(widgets);
    expect(dual).not.toBeNull();
    expect(dual!.left.map((i) => i.widget.id)).toEqual(['tall-left', 'top-right', 'bottom-right']);
    expect(dual!.right.map((i) => i.widget.id)).toEqual(['footer']);
    expect(dual!.right[0]!.y).toBe(0);
  });

  it('возвращает null для слишком короткого дашборда или одной секции', () => {
    expect(splitWidgetsIntoDualColumns([banner('a', 0, 0, 12, 8)])).toBeNull();
    expect(
      splitWidgetsIntoDualColumns([banner('a', 0, 0, 12, 4), banner('b', 0, 4, 12, 4)]),
    ).toBeNull();
  });

  it('sortWidgetsReadingOrder сортирует виджеты по y, затем по x и id', () => {
    const sorted = sortWidgetsReadingOrder([
      banner('b', 6, 3, 6, 4),
      banner('a', 0, 3, 6, 4),
      banner('top', 0, 0, 12, 3),
    ]);
    expect(sorted.map((w) => w.id)).toEqual(['top', 'a', 'b']);
  });

  it('resolveDashboardLayoutMode выбирает stack, single или dual по ширине и флагам', () => {
    expect(
      resolveDashboardLayoutMode({
        containerWidth: 0,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('single');

    expect(
      resolveDashboardLayoutMode({
        containerWidth: DASHBOARD_STACK_MAX_PX - 1,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('stack');

    expect(
      resolveDashboardLayoutMode({
        containerWidth: DASHBOARD_COMPACT_MAX_PX - 1,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('compact');

    expect(
      resolveDashboardLayoutMode({
        containerWidth: 1600,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('single');

    expect(
      resolveDashboardLayoutMode({
        containerWidth: DASHBOARD_DUAL_MIN_PX,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('dual');

    // Личный переключатель пользователя на широком экране («Одна колонка»).
    expect(
      resolveDashboardLayoutMode({
        containerWidth: 3100,
        isEditing: false,
        canSplitDual: true,
        widePreference: 'single',
      }),
    ).toBe('single');

    // В режиме редактирования всегда единая 12-колоночная сетка.
    expect(
      resolveDashboardLayoutMode({
        containerWidth: 3100,
        isEditing: true,
        canSplitDual: true,
        widePreference: 'dual',
      }),
    ).toBe('single');
  });

  it('buildCompactWidgets перестраивает 4 узких KPI в 2×2 (w=6), сохраняя графики 8+4 и пары 6+6', () => {
    const doc = defaultHomeDashboardDocument();
    const placed = buildCompactWidgets(doc.widgets);
    const kpis = placed.filter((item) => item.widget.kind === 'kpi');
    expect(kpis).toHaveLength(4);
    expect(kpis.map((item) => ({ x: item.x, y: item.y, w: item.w }))).toEqual([
      { x: 0, y: 0, w: 6 },
      { x: 6, y: 0, w: 6 },
      { x: 0, y: 3, w: 6 },
      { x: 6, y: 3, w: 6 },
    ]);
    // Графики ниже сдвинулись вниз без перекрытий и сохранили исходную ширину 8 + 4.
    const labor = placed.find((item) => item.widget.id === 'chart-labor-weeks')!;
    const status = placed.find((item) => item.widget.id === 'chart-tasks-status')!;
    expect(labor).toMatchObject({ x: 0, y: 6, w: 8 });
    expect(status).toMatchObject({ x: 8, y: 6, w: 4 });
  });
});
