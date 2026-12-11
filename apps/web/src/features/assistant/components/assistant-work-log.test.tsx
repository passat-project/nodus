// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type AssistantToolCall } from '@nodus/contracts';

import { AssistantWorkLog } from './assistant-work-log.js';

/**
 * Ход работы над ответом (#1422): вживую раскрыт и идёт в порядке событий;
 * после ответа — одна строка «Ход работы · N действий · X с», раскрытие по
 * клику. Только размышления — их собственный шеврон, без второй обёртки.
 */

function tool(overrides: Partial<AssistantToolCall> = {}): AssistantToolCall {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    toolId: 'tasks.list',
    title: 'Задачи: список',
    step: 1,
    status: 'done',
    args: null,
    resultPreview: null,
    durationMs: null,
    errorCode: null,
    href: null,
    hrefLabel: null,
    ...overrides,
  };
}

const NOTE = { step: 1, text: 'Сейчас посмотрю задачи.' };

function foldButton(): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(ui.assistant.workLogTitle) });
}

afterEach(cleanup);

describe('AssistantWorkLog', () => {
  it('ответ завершён: ход свёрнут в одну строку с числом действий и длительностью', () => {
    render(
      <AssistantWorkLog
        reasoning="Нужно проверить задачи."
        notes={[NOTE]}
        tools={[tool(), tool({ id: '10000000-0000-4000-8000-000000000002', step: 2 })]}
        streaming={false}
        workMs={8_200}
      />,
    );

    const button = foldButton();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toContain('2 действия');
    expect(button.textContent).toContain('8 с');
    // Свёрнуто — значит в ленте нет ни реплик, ни вызовов, ни размышлений.
    expect(screen.queryByText(NOTE.text)).toBeNull();
    expect(screen.queryByText('Задачи: список')).toBeNull();
    expect(screen.queryByText(ui.assistant.reasoningTitle)).toBeNull();
  });

  it('клик раскрывает ход в порядке событий, повторный — сворачивает', () => {
    const { container } = render(
      <AssistantWorkLog
        reasoning={null}
        notes={[NOTE, { step: 2, text: 'Теперь письма.' }]}
        tools={[
          tool(),
          tool({
            id: '10000000-0000-4000-8000-000000000002',
            step: 2,
            toolId: 'letters.list',
            title: 'Письма: реестр',
          }),
        ]}
        streaming={false}
        workMs={null}
      />,
    );

    fireEvent.click(foldButton());
    expect(foldButton().getAttribute('aria-expanded')).toBe('true');
    const text = container.textContent ?? '';
    const order = [NOTE.text, 'Задачи: список', 'Теперь письма.', 'Письма: реестр'].map((part) =>
      text.indexOf(part),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);

    fireEvent.click(foldButton());
    expect(screen.queryByText('Задачи: список')).toBeNull();
  });

  it('пока ответ готовится — ход раскрыт без строки-свёртки', () => {
    render(
      <AssistantWorkLog reasoning={null} notes={[NOTE]} tools={[tool()]} streaming workMs={null} />,
    );

    expect(
      screen.queryByRole('button', { name: new RegExp(ui.assistant.workLogTitle) }),
    ).toBeNull();
    expect(screen.getByText(NOTE.text)).toBeTruthy();
    expect(screen.getByText('Задачи: список')).toBeTruthy();
  });

  it('без длительности и без вызовов строка не выдумывает числа', () => {
    render(
      <AssistantWorkLog
        reasoning={null}
        notes={[NOTE]}
        tools={[]}
        streaming={false}
        workMs={null}
      />,
    );
    expect(foldButton().textContent).toBe(ui.assistant.workLogTitle);
  });

  it('только размышления — их шеврон, второй свёртки нет; пустой ход не рисуется', () => {
    const { container, rerender } = render(
      <AssistantWorkLog reasoning="Думаю." notes={[]} tools={[]} streaming={false} workMs={900} />,
    );
    expect(container.querySelector('details')).not.toBeNull();
    expect(container.querySelector('[data-assistant-work-log]')).toBeNull();

    rerender(
      <AssistantWorkLog
        reasoning={null}
        notes={[]}
        tools={[tool({ toolId: 'ui.open_entity' })]}
        streaming={false}
        workMs={900}
      />,
    );
    expect(container.firstChild).toBeNull();
  });
});
