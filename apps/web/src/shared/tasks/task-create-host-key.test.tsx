// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** #1279: новое открытие окна создания — новый экземпляр; закрытие оставляет
 *  окно смонтированным, чтобы доиграла анимация. */

const h = vi.hoisted(() => ({ mounts: 0 }));

vi.mock('./task-create-window.js', async () => {
  const React = await import('react');
  return {
    TaskCreateWindow: ({ open }: { open: boolean }) => {
      React.useEffect(() => {
        h.mounts += 1;
      }, []);
      return React.createElement('div', { 'data-testid': 'window', 'data-open': String(open) });
    },
  };
});

import { TaskCreateHost } from './task-create-host.js';
import { closeTaskCreate, openTaskCreate } from './task-create-store.js';

describe('TaskCreateHost — экземпляр окна на открытие (#1279)', () => {
  afterEach(() => {
    cleanup();
    closeTaskCreate();
    h.mounts = 0;
  });

  it('закрытие не размонтирует, повторное открытие монтирует новое окно', () => {
    render(<TaskCreateHost />);
    expect(h.mounts).toBe(1);

    act(() => openTaskCreate());
    expect(h.mounts).toBe(2);

    act(() => closeTaskCreate());
    expect(h.mounts).toBe(2);

    act(() => openTaskCreate());
    expect(h.mounts).toBe(3);
  });
});
