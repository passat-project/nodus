// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toasterProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const sonnerMocks = vi.hoisted(() => ({
  toasts: [] as Array<{ id: string | number; type?: string; action?: unknown }>,
  dismiss: vi.fn(),
}));

vi.mock('sonner', () => ({
  useSonner: () => ({ toasts: sonnerMocks.toasts }),
  toast: { dismiss: sonnerMocks.dismiss },
}));

vi.mock('@nodus/ui/components/sonner', () => ({
  Toaster: (props: Record<string, unknown>) => {
    toasterProps.current = props;
    return <div data-testid="mock-toaster" />;
  },
}));

import { AppToaster } from './app-toaster.js';

describe('AppToaster (#1283)', () => {
  beforeEach(() => {
    toasterProps.current = null;
    sonnerMocks.toasts = [];
    sonnerMocks.dismiss.mockReset();
  });

  afterEach(cleanup);

  it('на десктопе оставляет штатный Toaster без мобильного позиционирования и фильтрации', () => {
    sonnerMocks.toasts = [{ id: 's-1', type: 'success' }];

    render(<AppToaster theme="light" isMobile={false} />);

    expect(toasterProps.current?.position).toBeUndefined();
    expect(toasterProps.current?.visibleToasts).toBeUndefined();
    expect(sonnerMocks.dismiss).not.toHaveBeenCalled();
  });

  it('на мобильном выводит тосты сверху (top-center, 1 штука) и гасит пассивные success без action', () => {
    sonnerMocks.toasts = [
      { id: 's-passive', type: 'success' },
      { id: 's-undo', type: 'success', action: { label: 'Отменить', onClick: vi.fn() } },
      { id: 'e-1', type: 'error' },
      { id: 'w-1', type: 'warning' },
      { id: 'i-1', type: 'info' },
    ];

    render(<AppToaster theme="dark" isMobile={true} />);

    expect(toasterProps.current?.position).toBe('top-center');
    expect(toasterProps.current?.visibleToasts).toBe(1);
    expect(toasterProps.current?.swipeDirections).toEqual(['top', 'left', 'right']);
    expect(sonnerMocks.dismiss).toHaveBeenCalledTimes(1);
    expect(sonnerMocks.dismiss).toHaveBeenCalledWith('s-passive');
  });
});
