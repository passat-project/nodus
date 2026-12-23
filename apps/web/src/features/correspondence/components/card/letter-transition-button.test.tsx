// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowTransition } from '@nodus/contracts';

import { ActionBarCompactProvider } from '../../../../shared/ui/entity-card/action-bar-compact.js';
import { letterExternalBlockers, LetterTransitionButton } from './letter-transition-button.js';

/** Фабрика перехода письма для проверки разделения вводных и внешних блокеров (#1453). */
function makeTransition(overrides: Partial<WorkflowTransition> = {}): WorkflowTransition {
  return {
    id: 'tr-1',
    name: 'Отправить на подпись',
    toStageId: 'st-2',
    toStageName: 'На подписи',
    toStageState: 'active',
    toStageColor: 'info',
    toStageOutcome: null,
    toStageOrder: 2,
    display: 'primary',
    intent: 'action',
    form: null,
    blockedBy: [],
    validators: [],
    canOverride: false,
    ...overrides,
  };
}

describe('LetterTransitionButton — единая модель блокеров писем (#1453)', () => {
  afterEach(cleanup);

  it('не помечает кнопку замком и не затемняет её при fields_required без формы', () => {
    const onClick = vi.fn();
    const tr = makeTransition({
      form: null,
      blockedBy: [{ kind: 'fields_required', fields: ['resolution'] }],
    });
    expect(letterExternalBlockers(tr.blockedBy)).toEqual([]);

    render(
      <LetterTransitionButton
        transition={tr}
        main
        running={false}
        isMobile={false}
        baseClassName="base-btn"
        onClick={onClick}
      />,
    );

    const btn = screen.getByRole('button', { name: tr.name });
    expect(btn.getAttribute('data-blocked')).toBeNull();
    expect(btn.querySelector('[data-slot-lock]')).toBeNull();
    expect(btn.className).toContain('bg-primary');
    expect(btn.className).not.toContain('opacity-50');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('показывает замок слева и спокойный стиль без opacity-50 при внешнем блокере', () => {
    const tr = makeTransition({
      name: 'Закрыто: ответ направлен',
      blockedBy: [{ kind: 'formula', title: 'Нет зарегистрированного ответа' }],
    });
    expect(letterExternalBlockers(tr.blockedBy)).toHaveLength(1);

    render(
      <LetterTransitionButton
        transition={tr}
        main
        running={false}
        isMobile={false}
        baseClassName="base-btn"
        onClick={vi.fn()}
      />,
    );

    const btn = screen.getByRole('button', { name: tr.name });
    expect(btn.getAttribute('data-blocked')).toBe('true');
    expect(btn.querySelector('[data-slot-lock]')).toBeTruthy();
    expect(btn.className).not.toContain('opacity-50');
    expect(btn.className).toContain('bg-muted/40');
  });

  it('в компактном режиме вторичная кнопка — иконка с подсказкой, главная остаётся полной (#1539)', () => {
    const mainTr = makeTransition({ name: 'Отправить на подпись' });
    const secondaryTr = makeTransition({ id: 'tr-2', name: 'Вернуть автору', display: 'button' });
    render(
      <ActionBarCompactProvider compact>
        <LetterTransitionButton
          transition={secondaryTr}
          main={false}
          running={false}
          isMobile={false}
          baseClassName="base-btn"
          onClick={vi.fn()}
        />
        <LetterTransitionButton
          transition={mainTr}
          main
          running={false}
          isMobile={false}
          baseClassName="base-btn"
          onClick={vi.fn()}
        />
      </ActionBarCompactProvider>,
    );
    const secondary = screen.getByRole('button', { name: 'Вернуть автору' });
    expect(secondary.textContent).toBe('');
    expect(secondary.getAttribute('title')).toContain('Вернуть автору');
    expect(secondary.className).toContain('px-2');

    const primary = screen.getByRole('button', { name: 'Отправить на подпись' });
    expect(primary.getAttribute('data-action-primary')).toBe('');
    expect(primary.textContent).toContain('Отправить на подпись');
    expect(primary.className).toContain('shrink-0');
    expect(primary.className).not.toContain('min-w-0');
  });

  it('на мобильном главная кнопка усекается (min-w-0 + truncate), не выталкивая соседей (#1539)', () => {
    const mainTr = makeTransition({ name: 'Очень длинное название главного перехода' });
    render(
      <LetterTransitionButton
        transition={mainTr}
        main
        running={false}
        isMobile
        baseClassName="base-btn"
        onClick={vi.fn()}
      />,
    );
    const primary = screen.getByRole('button', { name: mainTr.name });
    expect(primary.className).toContain('min-w-0');
    expect(primary.className).toContain('flex-1');
    expect(primary.className).not.toContain('shrink-0');
    expect(primary.querySelector('span')?.className).toContain('truncate');
  });
});
