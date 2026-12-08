// @vitest-environment jsdom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { useStructureCardLayout } from './use-structure-card-layout.js';

/**
 * Глобальный замер строк карточек (#1287): максимум по каждому полю, точная
 * высота самой заполненной карточки, сброс при смене данных/раскрытия,
 * независимость от transform: scale полотна.
 */

const EMPTY_STATS = new Map();
const EMPTY_EXPANDED = new Set<string>();
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

function Harness({
  roots,
  nameHeight,
  cardHeight,
}: {
  roots: object;
  nameHeight: number;
  cardHeight: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { cardHeight: measured, cssVars } = useStructureCardLayout(ref, {
    roots,
    statsById: EMPTY_STATS,
    expandedIds: EMPTY_EXPANDED,
  });
  return (
    <div ref={ref}>
      <span data-structure-field="name" data-test-height={nameHeight}>
        Имя подразделения
      </span>
      <span data-structure-field="head-name" data-test-height={22}>
        Имя руководителя
      </span>
      <span data-structure-field="position" data-test-height={32}>
        Должность
      </span>
      <span data-structure-field="deputy" data-test-height={32}>
        Заместитель
      </span>
      <div data-tree-node data-test-height={cardHeight} />
      <output
        data-testid="out"
        data-height={measured ?? 'null'}
        data-name={cssVars['--structure-name-min-h']}
        data-head={cssVars['--structure-head-name-min-h']}
        data-position={cssVars['--structure-position-min-h']}
        data-deputy={cssVars['--structure-deputy-min-h']}
      />
    </div>
  );
}

beforeEach(() => {
  // clientHeight/offsetHeight — layout-px; rect намеренно отдаёт масштабированные
  // 380px, чтобы тест ловил возврат к getBoundingClientRect под зумом.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return Number(this.dataset.testHeight ?? 0);
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return Number(this.dataset.testHeight ?? 0);
    },
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    height: 380,
    width: 0,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  if (originalOffsetHeight) {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  }
});

describe('useStructureCardLayout (#1287)', () => {
  it('берёт максимум строк по полю и общую высоту; offsetHeight, не масштабированный rect', async () => {
    render(<Harness roots={{ id: 1 }} nameHeight={48} cardHeight={242} />);
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.height).toBe('242');
      expect(out.dataset.name).toBe('48px');
      expect(out.dataset.head).toBe('22px');
      expect(out.dataset.position).toBe('32px');
      expect(out.dataset.deputy).toBe('32px');
    });
  });

  it('при смене данных пересчитывает строки заново', async () => {
    const { rerender } = render(<Harness roots={{ id: 1 }} nameHeight={48} cardHeight={242} />);
    await waitFor(() => expect(screen.getByTestId('out').dataset.name).toBe('48px'));
    rerender(<Harness roots={{ id: 2 }} nameHeight={60} cardHeight={260} />);
    await waitFor(() => {
      expect(screen.getByTestId('out').dataset.name).toBe('60px');
      expect(screen.getByTestId('out').dataset.height).toBe('260');
    });
  });

  it('нулевой замер — запасная высота, не нулевая карточка', async () => {
    render(<Harness roots={{ id: 1 }} nameHeight={48} cardHeight={0} />);
    await waitFor(() => expect(screen.getByTestId('out').dataset.height).toBe('269'));
  });
});
