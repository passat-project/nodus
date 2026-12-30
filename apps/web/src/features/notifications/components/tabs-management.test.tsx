// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { NotificationPage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { api } from '../../../shared/api-client.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { useNotificationTabsStore } from '../model/tabs-prefs-store.js';
import { NotificationsCenterDialog } from './notifications-center-dialog.js';

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../shared/api-client.js', () => ({
  api: vi.fn(),
}));

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function mockEmptyNotificationsApi() {
  vi.mocked(api).mockImplementation(async (url) => {
    const path = String(url);
    if (path.includes('/notifications/summary')) {
      return { attention: 0, urgent: 0, high: 0, medium: 0, low: 0 };
    }
    if (path.includes('/notifications/settings')) {
      return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
    }
    return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
  });
}

afterEach(() => {
  cleanup();
  vi.mocked(api).mockReset();
  useNotificationDetailStore.getState().reset();
  useNotificationTabsStore.setState({ custom: [], hiddenSystem: [], order: [] });
});

describe('Управление вкладками Центра уведомлений и 2-колоночный конструктор (#2072)', () => {
  it('кнопка «+» открывает встроенный конструктор без системных вкладок, поиск и подгруппы работают', async () => {
    mockEmptyNotificationsApi();
    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    fireEvent.click(await screen.findByRole('button', { name: ui.notifications.tabCreate }));

    // Встроенный экран конструктора открыт вместо ленты — системных тумблеров внутри нет.
    expect(screen.getByText(ui.notifications.tabsDialogCreate)).toBeTruthy();
    expect(screen.queryByText(ui.notifications.tabsManageAllPinned)).toBeNull();

    // Вводим название и выбираем подгруппу «Письма и почта» внутри категории work_other.
    const nameInput = screen.getByLabelText(ui.notifications.tabsNameLabel);
    fireEvent.change(nameInput, { target: { value: 'Только письма' } });

    fireEvent.click(
      screen.getByRole('button', { name: new RegExp(ui.notifications.categoryLabels.work_other) }),
    );
    expect(screen.getByText(ui.notifications.tabsSubgroupLabels.letters)).toBeTruthy();

    // Выбираем один тип события через поиск по всем событиям.
    const searchInput = screen.getByLabelText(ui.notifications.tabsEventsSearchPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'Поступило письмо' } });
    const letterCheckbox = screen.getByRole('checkbox', {
      name: new RegExp(ui.notifications.kindTitles['letter.arrived']),
    });
    fireEvent.click(letterCheckbox);

    // Очищаем поиск: у категории work_other отображается частичный выбор (indeterminate) и счётчик.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.searchClear }));
    const categoryCheckbox = screen.getByRole('checkbox', {
      name: ui.notifications.categoryLabels.work_other,
    });
    expect(categoryCheckbox.getAttribute('data-state')).toBe('indeterminate');

    // Создаём вкладку — конструктор закрывается, новая вкладка становится активной.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.tabsCreateButton }));

    await waitFor(() => {
      const createdTab = screen.getByRole('tab', { name: /Только письма/ });
      expect(createdTab.getAttribute('aria-selected')).toBe('true');
    });
    expect(useNotificationTabsStore.getState().custom).toHaveLength(1);
    expect(useNotificationTabsStore.getState().custom[0]?.kinds).toEqual(['letter.arrived']);
  });

  it('поповер «Настроить вкладки» мгновенно включает/выключает системные, редактирует и удаляет свои', async () => {
    mockEmptyNotificationsApi();
    useNotificationTabsStore.getState().addTab('Каналы', ['chat.channel_post'], []);
    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    fireEvent.click(await screen.findByRole('button', { name: ui.notifications.tabsManage }));

    expect(screen.getByText(ui.notifications.tabsManageTitle)).toBeTruthy();
    expect(screen.getByText(ui.notifications.tabsManageAllPinned)).toBeTruthy();

    // Выключаем системную вкладку «Задачи» — она сразу исчезает с полосы вкладок.
    const tasksSwitch = screen.getByRole('switch', { name: ui.notifications.pillTasks });
    fireEvent.click(tasksSwitch);
    expect(
      screen.queryByRole('tab', { name: new RegExp(`^${ui.notifications.pillTasks}`) }),
    ).toBeNull();
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual(['tasks']);

    // Кнопка «Сбросить» возвращает скрытую системную вкладку.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.tabsManageReset }));
    expect(useNotificationTabsStore.getState().hiddenSystem).toEqual([]);

    // Редактируем пользовательскую вкладку из поповера.
    fireEvent.click(screen.getByRole('button', { name: `${ui.notifications.tabsEdit}: Каналы` }));
    expect(screen.getByText(ui.notifications.tabsDialogEdit)).toBeTruthy();

    // Удаляем вкладку прямо из шапки редактора.
    fireEvent.click(screen.getByRole('button', { name: ui.notifications.tabsDelete }));
    expect(useNotificationTabsStore.getState().custom).toHaveLength(0);
  });

  it('кнопка «Сбросить» появляется при перестановке двух пользовательских вкладок и ПКМ системной открывает управление', async () => {
    mockEmptyNotificationsApi();
    const firstId = useNotificationTabsStore.getState().addTab('Письма', ['letter.arrived'], []);
    const secondId = useNotificationTabsStore
      .getState()
      .addTab('Каналы', ['chat.channel_post'], []);
    // Меняем порядок только двух своих вкладок, не трогая системные.
    useNotificationTabsStore
      .getState()
      .setOrder(['tasks', 'task_chats', 'mentions', 'urgent', 'high', secondId, firstId]);

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    // Открываем ПКМ-меню на системной вкладке «Задачи» и жмём «Настроить вкладки».
    const tasksTab = await screen.findByRole('tab', {
      name: new RegExp(`^${ui.notifications.pillTasks}`),
    });
    fireEvent.contextMenu(tasksTab);
    fireEvent.click(await screen.findByText(ui.notifications.tabsManage));

    // Поповер открылся и кнопка «Сбросить» видна из-за изменённого порядка своих вкладок.
    const resetBtn = await screen.findByRole('button', { name: ui.notifications.tabsManageReset });
    fireEvent.click(resetBtn);
    expect(useNotificationTabsStore.getState().order).toEqual([]);
  });

  it('вложенный Dialog (overlay=false) и Popover останавливают wheel, а Checkbox поддерживает indeterminate', () => {
    const outerWheelNested = vi.fn();
    const { rerender } = render(
      <div onWheel={outerWheelNested}>
        <Dialog open>
          <DialogContent overlay={false} showCloseButton={false}>
            <DialogTitle>Вложенное окно</DialogTitle>
            <div data-testid="nested-scroll">Контент</div>
          </DialogContent>
        </Dialog>
      </div>,
    );

    // Событие wheel внутри вложенного Dialog не всплывает наружу (родительский RemoveScroll его не глушит).
    fireEvent.wheel(screen.getByTestId('nested-scroll'), { deltaY: 120 });
    expect(outerWheelNested).not.toHaveBeenCalled();

    const outerWheelPopover = vi.fn();
    rerender(
      <div onWheel={outerWheelPopover}>
        <Popover open>
          <PopoverTrigger asChild>
            <button type="button">Открыть</button>
          </PopoverTrigger>
          <PopoverContent>
            <div data-testid="popover-scroll">Список</div>
          </PopoverContent>
        </Popover>
        <Checkbox checked="indeterminate" aria-label="Частичный выбор" />
      </div>,
    );

    fireEvent.wheel(screen.getByTestId('popover-scroll'), { deltaY: 120 });
    expect(outerWheelPopover).not.toHaveBeenCalled();

    const checkbox = screen.getByRole('checkbox', { name: 'Частичный выбор' });
    expect(checkbox.getAttribute('data-state')).toBe('indeterminate');
  });
});
