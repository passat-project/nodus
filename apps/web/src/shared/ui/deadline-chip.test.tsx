// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { DeadlineChip } from './deadline-chip.js';

/** Просрочка — цвет и скрытое слово: зрячий видит красный чип, скринридер —
 *  «просрочена». Видимого текста «Просрочена» в чипе быть не должно (#734). */
describe('DeadlineChip (#734)', () => {
  afterEach(() => cleanup());

  it('просроченный срок: слово только в sr-only, год прошлого года виден, подсказка всегда с годом', () => {
    const { container } = render(
      <DeadlineChip deadline="2020-01-15T10:00:00.000Z" state="active" />,
    );

    const hidden = container.querySelector('.sr-only');
    expect(hidden?.textContent).toContain(ui.tasks.overdue);
    expect(container.textContent?.replace(hidden?.textContent ?? '', '')).not.toContain(
      ui.tasks.overdue,
    );
    expect(container.textContent).toContain('15.01.2020');
    expect(container.querySelector('[title]')?.getAttribute('title')).toContain('2020');
    expect(container.firstElementChild?.className).toContain('bg-danger-soft');
  });

  it('закрытая задача: срок нейтрален, слова «просрочена» нет', () => {
    const { container } = render(<DeadlineChip deadline="2020-01-15T10:00:00.000Z" state="done" />);

    expect(container.querySelector('.sr-only')).toBeNull();
    expect(container.textContent).not.toContain(ui.tasks.overdue);
    expect(container.firstElementChild?.className).toContain('bg-muted');
  });

  /** Плотный режим (#730, #2078): карточка канбана узкая — в текущем году дата
   *  короткая «ДД.ММ, ЧЧ:ММ», в другом году добавляется год «ДД.ММ.ГГГГ, ЧЧ:ММ»,
   *  подсказка `title` всегда содержит год, а без срока чип не рисуется. */
  it('compact: короткая дата в текущем году, полный год в другом году и ничего без срока', () => {
    const currentYear = new Date().getFullYear();
    const nextYear = currentYear + 1;
    const { container, rerender } = render(
      <DeadlineChip compact deadline={`${currentYear}-11-12T14:00:00.000Z`} state="active" />,
    );
    expect(container.textContent).toContain('12.11');
    expect(container.textContent).not.toContain(String(currentYear));
    expect(container.textContent).not.toContain('ноября');
    expect(container.querySelector('[title]')?.getAttribute('title')).toContain(
      String(currentYear),
    );

    rerender(<DeadlineChip compact deadline={`${nextYear}-02-12T14:00:00.000Z`} state="active" />);
    expect(container.textContent).toContain(`12.02.${nextYear}`);
    expect(container.querySelector('[title]')?.getAttribute('title')).toContain(String(nextYear));

    rerender(<DeadlineChip compact deadline={null} state="active" />);
    expect(container.textContent).toBe('');
  });
});
