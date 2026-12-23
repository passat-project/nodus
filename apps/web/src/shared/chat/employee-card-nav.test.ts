// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerCardBridge } from '../lib/card-bridge.js';
import {
  EmployeeCardNavProvider,
  employeeCardTabForConversation,
  openEmployeeCardFromChat,
  peekEmployeeCardTab,
  stageEmployeeCardTab,
  subscribeEmployeeCardTab,
  takeEmployeeCardTab,
  useChatEmployeeCardStartTab,
} from './employee-card-nav.js';

/** Профиль сотрудника из мессенджера (#972, #1618): одноразовая пристойка
 *  стартовой вкладки («Чат» из групп/каналов, «Задачи» из ЛС) + подписка
 *  живой карточки + провайдер контекста беседы. */

const USER = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';

afterEach(() => {
  takeEmployeeCardTab(USER);
  takeEmployeeCardTab(OTHER);
});

describe('employee-card-nav', () => {
  it('пристойка одноразовая и только для своего сотрудника', () => {
    expect(takeEmployeeCardTab(OTHER)).toBe(null);
    stageEmployeeCardTab(USER, 'tasks');
    expect(takeEmployeeCardTab(OTHER)).toBe(null);
    expect(takeEmployeeCardTab(USER)).toBe('tasks');
    expect(takeEmployeeCardTab(USER)).toBe(null);
  });

  it('peek читает пристойку без потребления — StrictMode-инициализатор не теряет вкладку (#1792)', () => {
    stageEmployeeCardTab(USER, 'tasks');
    expect(peekEmployeeCardTab(USER)).toBe('tasks');
    expect(peekEmployeeCardTab(USER)).toBe('tasks');
    expect(takeEmployeeCardTab(USER)).toBe('tasks');
    expect(peekEmployeeCardTab(USER)).toBe(null);
  });

  it('подписка срабатывает на пристойку, потребление — в колбэке', () => {
    const seen: (string | null)[] = [];
    const unsub = subscribeEmployeeCardTab(() => seen.push(takeEmployeeCardTab(USER)));
    stageEmployeeCardTab(OTHER, 'tasks'); // чужой — колбэк молчит (null)
    expect(seen).toEqual([null]);
    expect(takeEmployeeCardTab(OTHER)).toBe('tasks'); // чужая пристойка не съедена
    stageEmployeeCardTab(USER, 'chat');
    expect(seen).toEqual([null, 'chat']); // съедена сразу — no-op openCard не мешает
    unsub();
    stageEmployeeCardTab(USER, 'tasks');
    expect(takeEmployeeCardTab(USER)).toBe('tasks'); // после отписки ждёт потребителя
  });

  it('клик из чата: по умолчанию открывает «Чат», при явном tasks — «Задачи»', () => {
    const opener = vi.fn();
    const close = registerCardBridge(opener);
    const rect = { x: 10, y: 20, width: 36, height: 36 };
    openEmployeeCardFromChat(USER, rect);
    expect(opener).toHaveBeenCalledWith({ kind: 'employee', id: USER }, rect);
    expect(takeEmployeeCardTab(USER)).toBe('chat');

    openEmployeeCardFromChat(USER, rect, 'tasks');
    expect(takeEmployeeCardTab(USER)).toBe('tasks');
    close();
  });

  it('employeeCardTabForConversation: ЛС → Задачи, групповые/каналы/сущности → Чат', () => {
    expect(employeeCardTabForConversation('direct')).toBe('tasks');
    expect(employeeCardTabForConversation('group')).toBe('chat');
    expect(employeeCardTabForConversation('project_channel')).toBe('chat');
    expect(employeeCardTabForConversation('project_chat')).toBe('chat');
    expect(employeeCardTabForConversation('project_node')).toBe('chat');
    expect(employeeCardTabForConversation('task')).toBe('chat');
    expect(employeeCardTabForConversation('letter')).toBe('chat');
    expect(employeeCardTabForConversation(null)).toBe('chat');
    expect(employeeCardTabForConversation(undefined)).toBe('chat');
  });

  it('EmployeeCardNavProvider прокидывает стартовую вкладку по типу беседы', () => {
    function Probe() {
      return createElement('span', { 'data-testid': 'tab' }, useChatEmployeeCardStartTab());
    }
    const { rerender } = render(
      createElement(EmployeeCardNavProvider, {
        conversationType: 'direct',
        children: createElement(Probe),
      }),
    );
    expect(screen.getByTestId('tab').textContent).toBe('tasks');

    rerender(
      createElement(EmployeeCardNavProvider, {
        conversationType: 'group',
        children: createElement(Probe),
      }),
    );
    expect(screen.getByTestId('tab').textContent).toBe('chat');
  });
});
