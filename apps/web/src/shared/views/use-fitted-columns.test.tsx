// @vitest-environment jsdom
import { act, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useFittedColumnWidths } from './use-fitted-columns.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Авто-раскладка колонок (#937, #1490): ширина по содержимому, свободная
 * ширина зоны — гибким колонкам (`flex`; в таблицах без flex — всем без ручной
 * ширины), но ручной ресайз одной колонки НЕ сдвигает соседние колонки.
 */

const ZONE = 1000;

const SIZES = ['clientWidth', 'scrollWidth', 'offsetWidth'] as const;
type Size = (typeof SIZES)[number];

/** Исходные геттеры jsdom — возвращаем их после теста. */
const originals = new Map<Size, PropertyDescriptor | undefined>();
let currentZone = ZONE;

/** jsdom отдаёт нули: подставляем ширину зоны и содержимого (data-w). */
function mockGeometry(zone = ZONE) {
  currentZone = zone;
  for (const size of SIZES) {
    if (!originals.has(size)) {
      originals.set(size, Object.getOwnPropertyDescriptor(HTMLElement.prototype, size));
    }
    Object.defineProperty(HTMLElement.prototype, size, {
      configurable: true,
      get(this: HTMLElement) {
        return size === 'clientWidth' ? currentZone : Number(this.dataset.w ?? 0);
      },
    });
  }
}

function restoreGeometry() {
  for (const size of SIZES) {
    const original = originals.get(size);
    if (original) Object.defineProperty(HTMLElement.prototype, size, original);
    else delete (HTMLElement.prototype as unknown as Record<Size, unknown>)[size];
  }
}

function field(over: Partial<ViewField<FieldDef>> & Pick<FieldDef, 'id'>): ViewField<FieldDef> {
  return { label: over.id, defaultVisible: true, visible: true, ...over };
}

/** Ячейки строятся с data-w = измеренная ширина содержимого. */
function Harness({
  fields,
  content,
  widthSet = new Set<string>(),
  hasActions = false,
  isResizing = false,
  viewKey,
  manualEdits,
}: {
  fields: ViewField<FieldDef>[];
  content: Record<string, number>;
  widthSet?: ReadonlySet<string>;
  hasActions?: boolean;
  isResizing?: boolean;
  viewKey?: string;
  manualEdits?: Readonly<Record<string, number>>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const widths = useFittedColumnWidths({
    containerRef: ref,
    fields,
    widthSet,
    fixedTracksPx: uiPx(48),
    fixedTracksCount: 1,
    hasActions,
    hasRows: true,
    isResizing,
    viewKey,
    manualEdits,
  });
  return (
    <div ref={ref}>
      <div role="row">
        <span data-w="0" />
        {fields.map((item) => (
          <span key={item.id} data-cell-field={item.id}>
            <span data-w={String(content[item.id] ?? 0)} />
          </span>
        ))}
        {hasActions ? <span data-actions-cell data-w="100" /> : null}
      </div>
      <output data-testid="widths" data-widths={JSON.stringify(widths)} />
    </div>
  );
}

function widthsOf(getByTestId: (id: string) => HTMLElement): Record<string, number> {
  return JSON.parse(getByTestId('widths').dataset.widths ?? '{}') as Record<string, number>;
}

const sum = (widths: Record<string, number>) =>
  Object.values(widths).reduce((acc, width) => acc + width, 0);

afterEach(() => {
  restoreGeometry();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('useFittedColumnWidths', () => {
  it('колонки под текст, свободная ширина зоны раздаётся им же', async () => {
    mockGeometry();
    const fields = [
      field({ id: 'subject', minWidth: 100, maxWidth: 400 }),
      field({ id: 'date', minWidth: 80 }),
    ];
    const { getByTestId } = render(
      <Harness fields={fields} content={{ subject: 300, date: 100 }} />,
    );

    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    const widths = widthsOf(getByTestId);
    // Зона минус отступы строки, зазоры, ведущая колонка — ровно то, что делим.
    const available = ZONE - uiPx(16) * 2 - 2 * uiPx(12) - uiPx(48);
    expect(sum(widths)).toBe(available);
    expect(widths.subject).toBeGreaterThanOrEqual(uiPx(100));
    expect(widths.subject).toBeLessThanOrEqual(uiPx(400));
  });

  it('ширину, заданную человеком, не трогает', async () => {
    mockGeometry();
    const fields = [field({ id: 'subject', width: uiPx(200) }), field({ id: 'date' })];
    const { getByTestId } = render(
      <Harness
        fields={fields}
        content={{ subject: 20, date: 100 }}
        widthSet={new Set(['subject'])}
      />,
    );

    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    expect(widthsOf(getByTestId).subject).toBe(uiPx(200));
  });

  it('ручное сужение средней колонки НЕ сдвигает левые и правые незалоченные колонки (#1490)', async () => {
    mockGeometry(1200);
    const content = { number: 40, title: 260, stage: 120, assignee: 140 };
    const initialFields = [
      field({ id: 'number', minWidth: 48, maxWidth: 120 }),
      field({ id: 'title', minWidth: 160, maxWidth: 640 }),
      field({ id: 'stage', minWidth: 96, maxWidth: 640 }),
      field({ id: 'assignee', minWidth: 110, maxWidth: 640 }),
    ];
    const { getByTestId, rerender } = render(
      <Harness fields={initialFields} content={content} widthSet={new Set()} />,
    );
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(4));
    const before = widthsOf(getByTestId);

    // Пользователь потянул колонку `stage` посередине влево (уменьшил на 100px):
    // свободного места стало больше, но левые (`number`, `title`) и правая (`assignee`)
    // обязаны сохранить ровно прежние ширины.
    const resizedStage = Math.max(Math.round(uiPx(96)), before.stage! - 100);
    const afterResizeFields = initialFields.map((item) =>
      item.id === 'stage' ? { ...item, width: resizedStage } : item,
    );
    rerender(
      <Harness fields={afterResizeFields} content={content} widthSet={new Set(['stage'])} />,
    );

    const after = widthsOf(getByTestId);
    expect(after.stage).toBe(resizedStage);
    expect(after.number).toBe(before.number);
    expect(after.title).toBe(before.title);
    expect(after.assignee).toBe(before.assignee);
  });

  it('скрытие колонки пересчитывает незалоченные колонки под новую зону, не трогая залоченную', async () => {
    mockGeometry(1000);
    const content = { title: 200, stage: 120, assignee: 140 };
    const allFields = [
      field({ id: 'title', minWidth: 160, maxWidth: 640 }),
      field({ id: 'stage', minWidth: 96, maxWidth: 640, width: 150 }),
      field({ id: 'assignee', minWidth: 110, maxWidth: 640 }),
    ];
    const { getByTestId, rerender } = render(
      <Harness fields={allFields} content={content} widthSet={new Set(['stage'])} />,
    );
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(3));
    const before = widthsOf(getByTestId);

    // Скрыли `assignee` через шестерёнку — `title` должна вырасти, а залоченная `stage` устоять.
    rerender(
      <Harness fields={allFields.slice(0, 2)} content={content} widthSet={new Set(['stage'])} />,
    );
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    const after = widthsOf(getByTestId);
    expect(after.stage).toBe(150);
    expect(after.title).toBeGreaterThan(before.title!);
  });

  it('сброс настроек (очистка widthSet) возвращает авто-раскладку всем колонкам', async () => {
    mockGeometry(1000);
    const content = { title: 200, stage: 120 };
    const initial = [
      field({ id: 'title', minWidth: 160, maxWidth: 640 }),
      field({ id: 'stage', minWidth: 96, maxWidth: 640, width: 130 }),
    ];
    const { getByTestId, rerender } = render(
      <Harness fields={initial} content={content} widthSet={new Set(['stage'])} />,
    );
    await waitFor(() => expect(widthsOf(getByTestId).stage).toBe(130));

    // Нажали «Сбросить настройки» → widthSet стал пустым.
    rerender(
      <Harness
        fields={[
          field({ id: 'title', minWidth: 160, maxWidth: 640 }),
          field({ id: 'stage', minWidth: 96, maxWidth: 640 }),
        ]}
        content={content}
        widthSet={new Set()}
      />,
    );
    await waitFor(() => expect(widthsOf(getByTestId).stage).toBeGreaterThan(130));
  });

  it('перестановка порядка колонок (drag-reorder) не сбивает их ширины', async () => {
    mockGeometry(1000);
    const content = { a: 180, b: 120 };
    const fields = [
      field({ id: 'a', minWidth: 100, maxWidth: 400 }),
      field({ id: 'b', minWidth: 100, maxWidth: 400 }),
    ];
    const { getByTestId, rerender } = render(<Harness fields={fields} content={content} />);
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    const before = widthsOf(getByTestId);

    rerender(<Harness fields={[fields[1]!, fields[0]!]} content={content} />);
    expect(widthsOf(getByTestId)).toEqual(before);
  });

  it('содержимое шире зоны — колонки не сжимаются, уходят в скролл', async () => {
    mockGeometry();
    const fields = [field({ id: 'subject', maxWidth: 800 }), field({ id: 'date', maxWidth: 640 })];
    const { getByTestId } = render(
      <Harness fields={fields} content={{ subject: 700, date: 500 }} />,
    );

    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    const widths = widthsOf(getByTestId);
    expect(widths.subject).toBe(700 + uiPx(24));
    expect(widths.date).toBe(500 + uiPx(24));
    expect(sum(widths)).toBeGreaterThan(ZONE);
  });

  it('колонка действий забирает своё место из зоны', async () => {
    mockGeometry();
    const fields = [field({ id: 'subject', maxWidth: 2000 })];
    const { getByTestId } = render(
      <Harness fields={fields} content={{ subject: 600 }} hasActions />,
    );

    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(1));
    expect(sum(widthsOf(getByTestId))).toBe(ZONE - uiPx(16) * 2 - 2 * uiPx(12) - uiPx(48) - 100);
  });

  it('нераскрытая зона (0px) — раскладку не трогаем', () => {
    mockGeometry(0);
    const { getByTestId } = render(
      <Harness fields={[field({ id: 'subject' })]} content={{ subject: 300 }} />,
    );

    expect(widthsOf(getByTestId)).toEqual({});
  });

  it('повторный замер с теми же данными не меняет раскладку', async () => {
    mockGeometry();
    const content = { subject: 300 };
    const first = [field({ id: 'subject', minWidth: 100, maxWidth: 400 })];
    const { getByTestId, rerender } = render(<Harness fields={first} content={content} />);
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(1));
    const before = widthsOf(getByTestId);

    // Новый массив полей (новая ссылка) — раскладка стабильна.
    rerender(
      <Harness
        fields={[field({ id: 'subject', minWidth: 100, maxWidth: 400 })]}
        content={content}
      />,
    );

    expect(widthsOf(getByTestId)).toEqual(before);
  });

  it('игнорирует сдвиг clientWidth ≤ 20px в ResizeObserver (скроллбар после dblclick/клавиатуры)', async () => {
    let observerCallback: ResizeObserverCallback | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          observerCallback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    mockGeometry(1000);
    const content = { title: 200, stage: 120 };
    const fields = [
      field({ id: 'title', minWidth: 160, maxWidth: 640 }),
      field({ id: 'stage', minWidth: 96, maxWidth: 640 }),
    ];
    const { getByTestId } = render(<Harness fields={fields} content={content} />);
    await waitFor(() => expect(Object.keys(widthsOf(getByTestId))).toHaveLength(2));
    const before = widthsOf(getByTestId);

    // Появился вертикальный скроллбар (-14px): соседние колонки не должны сдвинуться.
    currentZone = 986;
    act(() => {
      observerCallback?.([], {} as ResizeObserver);
    });
    expect(widthsOf(getByTestId)).toEqual(before);

    // Реальный ресайз окна (-120px > 20px): авто-раскладка обновляется (из кэша).
    currentZone = 880;
    act(() => {
      observerCallback?.([], {} as ResizeObserver);
    });
    await waitFor(() => expect(sum(widthsOf(getByTestId))).toBeLessThan(sum(before)));
    vi.unstubAllGlobals();
  });

  it('сохраняет ручную ширину > авто-max до VIEW_FIELD_MAX_WIDTH при перезагрузке и правке (#1764, #1836)', async () => {
    mockGeometry(1000);
    const content = { title: 200, stage: 120 };
    const mk = (width: number) => [
      field({ id: 'title', minWidth: 160, maxWidth: 640, width }),
      field({ id: 'stage', minWidth: 96, maxWidth: 640 }),
    ];
    const widthSet = new Set(['title']);
    const { getByTestId, rerender } = render(
      <Harness fields={mk(1400)} content={content} widthSet={widthSet} />,
    );
    await waitFor(() => expect(widthsOf(getByTestId).title).toBe(1400));
    rerender(<Harness fields={mk(1550)} content={content} widthSet={widthSet} />);
    await waitFor(() => expect(widthsOf(getByTestId).title).toBe(1550));
    // Попытка превысить технический потолок VIEW_FIELD_MAX_WIDTH (1600) зажимается.
    rerender(<Harness fields={mk(2200)} content={content} widthSet={widthSet} />);
    await waitFor(() => expect(widthsOf(getByTestId).title).toBe(1600));
  });
});
