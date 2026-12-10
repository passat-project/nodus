// @vitest-environment jsdom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { useStructureCardLayout } from './use-structure-card-layout.js';

/**
 * Глобальная сетка карточек (#1287): общие высоты названия и зоны руководителя
 * (`--structure-name-min-h`, `--structure-head-min-h`) и точная высота самой
 * заполненной карточки. Высота — layout-`offsetHeight`, независимый от
 * transform: scale.
 */

const EMPTY_STATS = new Map();
const EMPTY_EXPANDED = new Set<string>();
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

function Harness({
  roots,
  titleHeight,
  headHeight,
  cardHeight,
}: {
  roots: object;
  titleHeight: number;
  headHeight: number;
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
      <span data-structure-field="name" data-test-height={titleHeight}>
        Имя подразделения
      </span>
      <span data-structure-field="head" data-test-height={headHeight}>
        Блок руководителя
      </span>
      <div data-tree-node data-test-height={cardHeight} />
      <output
        data-testid="out"
        data-height={measured ?? 'null'}
        data-name={cssVars['--structure-name-min-h']}
        data-head={cssVars['--structure-head-min-h']}
      />
    </div>
  );
}

beforeEach(() => {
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
  if (originalClientHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
  } else {
    delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  }
  if (originalOffsetHeight) {
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
  }
});

describe('useStructureCardLayout (#1287)', () => {
  it('глобальные название и зона руководителя, точная высота карточки; не rect', async () => {
    render(<Harness roots={{ id: 1 }} titleHeight={48} headHeight={84} cardHeight={242} />);
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.height).toBe('242');
      expect(out.dataset.name).toBe('48px');
      expect(out.dataset.head).toBe('84px');
    });
  });

  it('многострочные значения: общая зона и высота по самой высокой', async () => {
    render(<Harness roots={{ id: 1 }} titleHeight={110} headHeight={190} cardHeight={400} />);
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.name).toBe('110px');
      expect(out.dataset.head).toBe('190px');
      expect(out.dataset.height).toBe('400');
    });
  });

  it('при смене данных пересчитывает строки и высоту заново', async () => {
    const { rerender } = render(
      <Harness roots={{ id: 1 }} titleHeight={48} headHeight={84} cardHeight={242} />,
    );
    await waitFor(() => expect(screen.getByTestId('out').dataset.name).toBe('48px'));
    rerender(<Harness roots={{ id: 2 }} titleHeight={22} headHeight={42} cardHeight={220} />);
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.name).toBe('22px');
      expect(out.dataset.head).toBe('42px');
      expect(out.dataset.height).toBe('220');
    });
  });

  it('нулевой замер — запасная высота, не нулевая карточка', async () => {
    render(<Harness roots={{ id: 1 }} titleHeight={24} headHeight={22} cardHeight={0} />);
    await waitFor(() => expect(screen.getByTestId('out').dataset.height).toBe('269'));
  });
});
