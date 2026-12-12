import { describe, expect, it } from 'vitest';
import {
  defaultHomeDashboardDocument,
  getDashboardWidgets,
  type DashboardWidget,
} from '@nodus/contracts';

import {
  buildCompactWidgets,
  DASHBOARD_COMPACT_MAX_PX,
  DASHBOARD_STACK_MAX_PX,
  DASHBOARD_WIDE_OVERRIDE_MIN_PX,
  groupWidgetsIntoBands,
  resolveDashboardContainerMaxWidth,
  resolveDashboardLayoutMode,
  resolveEffectiveWidthMode,
  sortWidgetsReadingOrder,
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

/** Юнит-тесты адаптивной раскладки полотна v2 (без `dual`, с `standard | full`, Р4 #1466). */
describe('responsive-layout (#1201, #1466)', () => {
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
  });

  it('sortWidgetsReadingOrder сортирует виджеты по y, затем по x и id', () => {
    const sorted = sortWidgetsReadingOrder([
      banner('b', 6, 3, 6, 4),
      banner('a', 0, 3, 6, 4),
      banner('top', 0, 0, 12, 3),
    ]);
    expect(sorted.map((w) => w.id)).toEqual(['top', 'a', 'b']);
  });

  it('resolveDashboardLayoutMode выбирает stack, compact или grid (без dual)', () => {
    expect(resolveDashboardLayoutMode({ containerWidth: 0, isEditing: false })).toBe('grid');
    expect(
      resolveDashboardLayoutMode({ containerWidth: DASHBOARD_STACK_MAX_PX - 1, isEditing: false }),
    ).toBe('stack');
    expect(
      resolveDashboardLayoutMode({
        containerWidth: DASHBOARD_COMPACT_MAX_PX - 1,
        isEditing: false,
      }),
    ).toBe('compact');
    expect(resolveDashboardLayoutMode({ containerWidth: 1600, isEditing: false })).toBe('grid');
    expect(resolveDashboardLayoutMode({ containerWidth: 3100, isEditing: false })).toBe('grid');
    expect(resolveDashboardLayoutMode({ containerWidth: 500, isEditing: true })).toBe('grid');
  });

  it('resolveEffectiveWidthMode применяет личный override только в View на широких экранах >= 1800px', () => {
    expect(
      resolveEffectiveWidthMode({
        authorMode: 'standard',
        personalOverride: 'full',
        containerWidth: 1440,
        isEditing: false,
      }),
    ).toBe('standard');
    expect(
      resolveEffectiveWidthMode({
        authorMode: 'standard',
        personalOverride: 'full',
        containerWidth: DASHBOARD_WIDE_OVERRIDE_MIN_PX,
        isEditing: false,
      }),
    ).toBe('full');
    expect(
      resolveEffectiveWidthMode({
        authorMode: 'standard',
        personalOverride: 'full',
        containerWidth: 2560,
        isEditing: true,
      }),
    ).toBe('standard');
    expect(resolveDashboardContainerMaxWidth('standard', false)).toBe('max-w-[1640px]');
    expect(resolveDashboardContainerMaxWidth('full', false)).toBe('max-w-none');
  });

  it('buildCompactWidgets перестраивает 4 узких KPI в 2×2 (w=6), сохраняя графики 8+4', () => {
    const widgets = getDashboardWidgets(defaultHomeDashboardDocument());
    const placed = buildCompactWidgets(widgets);
    const kpis = placed.filter((item) => item.widget.kind === 'kpi');
    expect(kpis).toHaveLength(4);
    expect(kpis.map((item) => ({ x: item.x, y: item.y, w: item.w }))).toEqual([
      { x: 0, y: 0, w: 6 },
      { x: 6, y: 0, w: 6 },
      { x: 0, y: 3, w: 6 },
      { x: 6, y: 3, w: 6 },
    ]);
  });
});
