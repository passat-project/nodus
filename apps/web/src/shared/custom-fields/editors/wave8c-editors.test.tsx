// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CustomFieldDefinition } from '@nodus/contracts';

vi.mock('../../dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: [{ id: 'cur-byn', name: 'BYN', isActive: true }] }),
}));

import { LinkEditor } from './link-editor.js';
import { NumberEditor } from './number-editor.js';
import { RefPopover } from './ref-popover.js';
import { TextEditor } from './text-editor.js';

/** Строит минимальное определение кастомного поля для тестов редакторов. */
function makeDef(
  type: CustomFieldDefinition['type'],
  overrides: Partial<CustomFieldDefinition> = {},
): CustomFieldDefinition {
  return {
    id: `def-${type}`,
    name: `Поле ${type}`,
    type,
    settings: {},
    archived: false,
    ...overrides,
  } as CustomFieldDefinition;
}

/** Проверки синхронизации inline-редакторов, Escape в form-режиме и фильтрации RefPopover (W10-30, W10-31). */
describe('custom-field editors hardening (W10-30, W10-31)', () => {
  afterEach(() => {
    cleanup();
  });

  it('W10-30: TextEditor синхронизирует внешнее значение при входе в inline и не закрывается по Escape в form', () => {
    const onCommit = vi.fn();
    const def = makeDef('text');
    const { rerender, unmount } = render(
      <TextEditor
        definition={def}
        value="Старое"
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    rerender(
      <TextEditor
        definition={def}
        value="Новое"
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: def.name }));
    expect((screen.getByRole('textbox', { name: def.name }) as HTMLInputElement).value).toBe(
      'Новое',
    );
    unmount();

    render(
      <TextEditor
        definition={def}
        value="Форма"
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );
    const formInput = screen.getByRole('textbox', { name: def.name }) as HTMLInputElement;
    fireEvent.change(formInput, { target: { value: 'Черновик' } });
    fireEvent.keyDown(formInput, { key: 'Escape' });
    expect(formInput.isConnected).toBe(true);
    expect(formInput.value).toBe('Форма');
  });

  it('W10-30: NumberEditor и LinkEditor откатывают значение на Escape в form без исчезновения поля', () => {
    const numDef = makeDef('number');
    render(
      <NumberEditor
        definition={numDef}
        value={10}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    const numInput = screen.getByRole('textbox', { name: numDef.name }) as HTMLInputElement;
    fireEvent.change(numInput, { target: { value: '99' } });
    fireEvent.keyDown(numInput, { key: 'Escape' });
    expect(numInput.isConnected).toBe(true);
    expect(numInput.value).toBe('10');

    const linkDef = makeDef('link');
    render(
      <LinkEditor
        definition={linkDef}
        value="https://example.com"
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    const linkInput = screen.getByRole('textbox', { name: linkDef.name }) as HTMLInputElement;
    fireEvent.change(linkInput, { target: { value: 'bad-url' } });
    fireEvent.keyDown(linkInput, { key: 'Escape' });
    expect(linkInput.isConnected).toBe(true);
    expect(linkInput.value).toBe('https://example.com');
  });

  it('W10-30: NumberEditor (money, form) не стирает введённую сумму при открытии списка валют', () => {
    const moneyDef = makeDef('money');
    render(
      <NumberEditor
        definition={moneyDef}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );
    const input = screen.getByRole('textbox', { name: moneyDef.name }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1250' } });
    const trigger = screen.getByRole('combobox');
    fireEvent.blur(input, { relatedTarget: trigger });
    fireEvent.focus(trigger);
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(input.value).toBe('1250');
  });

  it('W10-31: RefPopover не режет серверные опции при clientFilter=false и ищет по hint при clientFilter=true', () => {
    const def = makeDef('task');
    const serverRender = render(
      <RefPopover
        props={{
          definition: def,
          value: undefined,
          refs: [],
          disabled: false,
          variant: 'form',
          onCommit: vi.fn(),
        }}
        kind="task"
        options={[{ id: 't-1', label: 'Согласовать смету', hint: '№ 421' }]}
        text="421"
        onTextChange={vi.fn()}
        open
        clientFilter={false}
      />,
    );
    expect(serverRender.getByText('Согласовать смету')).toBeTruthy();
    serverRender.unmount();

    const localRender = render(
      <RefPopover
        props={{
          definition: makeDef('node'),
          value: undefined,
          refs: [],
          disabled: false,
          variant: 'form',
          onCommit: vi.fn(),
        }}
        kind="node"
        options={[
          { id: 'p-1', label: 'ЖК Северный', hint: 'PRJ-77' },
          { id: 'p-2', label: 'Школа № 5', hint: 'PRJ-99' },
        ]}
        text="PRJ-77"
        onTextChange={vi.fn()}
        open
        clientFilter
      />,
    );
    expect(localRender.getByText('ЖК Северный')).toBeTruthy();
    expect(localRender.queryByText('Школа № 5')).toBeNull();
  });
});
