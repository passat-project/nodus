// @vitest-environment jsdom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { useStructureCardLayout } from './use-structure-card-layout.js';

/**
 * Глобальная сетка карточек структуры (#1287): естественные строки ФИО и
 * должности включают общий двухстрочный режим, затем меряется объединённый
 * блок ФИО+должность и точная высота самой заполненной карточки. Высота —
 * layout-`offsetHeight`, независимый от transform: scale полотна.
 */

const EMPTY_STATS = new Map();
const EMPTY_EXPANDED = new Set<string>();
const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');

interface HarnessProps {
  roots: object;
  titleHeight?: number;
  naturalNameHeight?: number;
  naturalPositionHeight?: number;
  headHeight?: number;
  deputyHeight?: number;
  cardHeight?: number;
}

function Harness({
  roots,
  titleHeight = 48,
  naturalNameHeight = 44,
  naturalPositionHeight = 40,
  headHeight = 84,
  deputyHeight = 32,
  cardHeight = 242,
}: HarnessProps) {
  const ref = useRef<HTMLDivElement>(null);
  const layout = useStructureCardLayout(ref, {
    roots,
    statsById: EMPTY_STATS,
    expandedIds: EMPTY_EXPANDED,
  });
  return (
    <div ref={ref}>
      <span data-structure-field="name" data-test-height={titleHeight}>
        Имя подразделения
      </span>
      <span data-structure-field="head-name" data-test-height={naturalNameHeight}>
        Имя руководителя
      </span>
      <span data-structure-field="position" data-test-height={naturalPositionHeight}>
        Должность
      </span>
      <span data-structure-field="head" data-test-height={headHeight}>
        Блок ФИО и должности
      </span>
      <span data-structure-field="deputy" data-test-height={deputyHeight}>
        Заместитель
      </span>
      <div data-tree-node data-test-height={cardHeight} />
      <output
        data-testid="out"
        data-height={layout.cardHeight ?? 'null'}
        data-name={layout.cssVars['--structure-name-min-h']}
        data-head={layout.cssVars['--structure-head-min-h']}
        data-deputy={layout.cssVars['--structure-deputy-min-h']}
        data-force-name={String(layout.forceNameTwo)}
        data-force-position={String(layout.forcePositionTwo)}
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
  it('двухстрочное ФИО включает режим для всех и общий блок; общая высота карточки', async () => {
    render(<Harness roots={{ id: 1 }} naturalNameHeight={44} naturalPositionHeight={40} />);
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.height).toBe('242');
      expect(out.dataset.name).toBe('48px');
      expect(out.dataset.head).toBe('84px');
      expect(out.dataset.deputy).toBe('32px');
      expect(out.dataset.forceName).toBe('true');
      expect(out.dataset.forcePosition).toBe('true');
    });
  });

  it('все значения в одну строку — без принудительного режима; блок 42px', async () => {
    render(
      <Harness
        roots={{ id: 1 }}
        naturalNameHeight={22}
        naturalPositionHeight={20}
        headHeight={42}
        cardHeight={220}
      />,
    );
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.height).toBe('220');
      expect(out.dataset.head).toBe('42px');
      expect(out.dataset.forceName).toBe('false');
      expect(out.dataset.forcePosition).toBe('false');
    });
  });

  it('при смене данных пересчитывает строки и высоту заново', async () => {
    const { rerender } = render(<Harness roots={{ id: 1 }} />);
    await waitFor(() => expect(screen.getByTestId('out').dataset.name).toBe('48px'));
    rerender(
      <Harness
        roots={{ id: 2 }}
        titleHeight={60}
        naturalNameHeight={22}
        naturalPositionHeight={20}
        headHeight={42}
        cardHeight={260}
      />,
    );
    await waitFor(() => {
      const out = screen.getByTestId('out');
      expect(out.dataset.name).toBe('60px');
      expect(out.dataset.height).toBe('260');
      expect(out.dataset.head).toBe('42px');
      expect(out.dataset.forceName).toBe('false');
    });
  });

  it('нулевой замер — запасная высота, не нулевая карточка', async () => {
    render(<Harness roots={{ id: 1 }} cardHeight={0} />);
    await waitFor(() => expect(screen.getByTestId('out').dataset.height).toBe('269'));
  });
});
