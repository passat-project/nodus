// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ui } from '@nodus/contracts';

import { StructureNodeHead } from './structure-node-head.js';

/**
 * Строка руководителя (#1287): объединённый блок ФИО+должность, чип на первой
 * строке, двухстрочный режим по словам, пустая вторая строка для одного слова,
 * fallback следует общему режиму, должность — без чипа.
 */

const head = {
  id: 'h-1',
  name: 'Клемантович Денис',
  positionName: 'Руководитель BIM',
  avatarUrl: null,
};

afterEach(() => {
  cleanup();
});

function nameLine(container: HTMLElement, index: string) {
  return container.querySelector(`[data-head-name-line="${index}"]`);
}

function positionLine(container: HTMLElement, index: string) {
  return container.querySelector(`[data-position-line="${index}"]`);
}

describe('StructureNodeHead (#1287)', () => {
  it('естественный режим: ФИО, чип сразу за ним, должность под именем', () => {
    render(<StructureNodeHead head={head} teamCount={4} />);
    const name = screen.getByText(head.name);
    const count = screen.getByTitle(ui.employees.teamCount);
    expect(name.getAttribute('data-structure-field')).toBe('head-name');
    expect(count.previousElementSibling).toBe(name);
    expect(screen.getByText(head.positionName).getAttribute('data-structure-field')).toBe(
      'position',
    );
    expect(document.querySelector('[data-structure-field="head"]')).toBeTruthy();
    expect(document.querySelector('[data-head-name-line]')).toBeNull();
  });

  it('двухстрочное ФИО: фамилия первой, имя второй; чип на первой строке', () => {
    const { container } = render(<StructureNodeHead head={head} teamCount={4} forceNameTwo />);
    expect(nameLine(container, '1')?.textContent).toBe('Клемантович');
    expect(nameLine(container, '2')?.textContent).toBe('Денис');
    const count = screen.getByTitle(ui.employees.teamCount);
    expect(count.previousElementSibling).toBe(nameLine(container, '1'));
    expect(screen.getAllByTitle(head.name).length).toBeGreaterThan(0);
  });

  it('3+ слов ФИО делятся по ширине, первая строка с фамилией', () => {
    const { container } = render(
      <StructureNodeHead
        head={{ ...head, name: 'Иванов Иван Иванович' }}
        teamCount={2}
        forceNameTwo
      />,
    );
    expect(nameLine(container, '1')?.textContent).toBe('Иванов');
    expect(nameLine(container, '2')?.textContent).toBe('Иван Иванович');
  });

  it('односложное ФИО — вторая строка пустая, чип на первой', () => {
    const { container } = render(
      <StructureNodeHead head={{ ...head, name: 'Денис' }} teamCount={1} forceNameTwo />,
    );
    expect(nameLine(container, '1')?.textContent).toBe('Денис');
    const second = nameLine(container, '2');
    expect(second?.textContent).toBe('\u00A0');
    expect(second?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(
      nameLine(container, '1'),
    );
  });

  it('fallback в общем двухстрочном режиме: «Руководитель» / «не назначен»', () => {
    const { container } = render(<StructureNodeHead head={null} teamCount={7} forceNameTwo />);
    expect(nameLine(container, '1')?.textContent).toBe('Руководитель');
    expect(nameLine(container, '2')?.textContent).toBe('не назначен');
    expect(nameLine(container, '1')?.className).toContain('text-muted-foreground');
    expect(screen.getByTitle(ui.employees.teamCount).previousElementSibling).toBe(
      nameLine(container, '1'),
    );
  });

  it('должность в двухстрочном режиме: две ровные части, без чипа', () => {
    const positionName = 'Первый заместитель директора-главный инженер';
    const { container } = render(
      <StructureNodeHead head={{ ...head, positionName }} teamCount={3} forcePositionTwo />,
    );
    expect(positionLine(container, '1')?.textContent).toBe('Первый заместитель');
    expect(positionLine(container, '2')?.textContent).toBe('директора-главный инженер');
    expect(screen.getByTitle(positionName)).toBeTruthy();
    expect(document.querySelector('[data-structure-field="position"]')).toBeNull();
  });

  it('односложная должность — вторая строка пустая', () => {
    const { container } = render(
      <StructureNodeHead head={{ ...head, positionName: 'BIM' }} teamCount={0} forcePositionTwo />,
    );
    expect(positionLine(container, '1')?.textContent).toBe('BIM');
    const second = positionLine(container, '2');
    expect(second?.textContent).toBe('\u00A0');
    expect(second?.getAttribute('aria-hidden')).toBe('true');
  });

  it('должности нет — блока должности нет, голова центрируется', () => {
    const { container } = render(
      <StructureNodeHead head={{ ...head, positionName: null }} teamCount={0} forceNameTwo />,
    );
    expect(container.querySelector('[data-position-line]')).toBeNull();
    expect(container.querySelector('[data-structure-field="position"]')).toBeNull();
    expect(container.querySelector('[data-structure-field="head"]')).toBeTruthy();
  });
});
