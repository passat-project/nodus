// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CounterpartyListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { MobileCounterpartyCardList } from './mobile-counterparty-card-list.js';

describe('MobileCounterpartyCardList', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит контрагента с УНП и вызывает onOpenCounterparty при клике', () => {
    const onOpen = vi.fn();
    const item = {
      id: 'cp-1',
      shortName: 'ООО СтройПроект',
      fullName: 'Общество с ограниченной ответственностью СтройПроект',
      unp: '190000123',
      archivedAt: null,
    } as unknown as CounterpartyListItem;

    render(
      <MobileCounterpartyCardList
        items={[item]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenCounterparty={onOpen}
        emptyTitle="Нет контрагентов"
      />,
    );

    expect(screen.getByText('ООО СтройПроект')).toBeTruthy();
    expect(screen.getByText(/190000123/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(onOpen).toHaveBeenCalledWith('cp-1');
  });

  it('при isError показывает ошибку и вызывает onRetry по клику (W14-17)', () => {
    const onRetry = vi.fn();
    render(
      <MobileCounterpartyCardList
        items={[]}
        isLoading={false}
        isError
        onRetry={onRetry}
        onLoadMore={vi.fn()}
        onOpenCounterparty={vi.fn()}
        emptyTitle="Нет контрагентов"
      />,
    );

    expect(screen.getByText(ui.common.loadError)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.common.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
