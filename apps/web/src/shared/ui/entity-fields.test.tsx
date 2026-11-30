// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { EntityFields, FieldRow } from './entity-fields.js';

/**
 * Лестница строки поля (#814): базовая грамматика карточек задач/писем
 * (flex-wrap + правило 21rem) не меняется; employee-профиль включает явную
 * ступень stacked ниже 22rem контейнера — без случайного переноса между
 * колонками и без раннего min-w-0.
 */

afterEach(cleanup);

function rowOf(container: HTMLElement): HTMLElement {
  return container.firstElementChild as HTMLElement;
}

describe('FieldRow — лестница employee-профиля (#814)', () => {
  it('без stackBelow: прежний flex-wrap и правило 21rem', () => {
    const { container } = render(
      <FieldRow icon={null} label="Метка">
        значение
      </FieldRow>,
    );
    const row = rowOf(container);
    expect(row.className).toContain('flex-wrap');
    expect(row.className).not.toContain('@max-[22rem]:flex-col');
    const value = row.lastElementChild as HTMLElement;
    expect(value.className).toContain('@max-[21rem]:min-w-0');
    expect(value.className).not.toContain('@max-[22rem]:min-w-0');
  });

  it('stackBelow: flex-nowrap, явный stacked ниже 22rem, без 21rem-компенсации', () => {
    const { container } = render(
      <FieldRow icon={null} label="Метка" stackedBelow>
        значение
      </FieldRow>,
    );
    const row = rowOf(container);
    expect(row.className).toContain('flex-nowrap');
    expect(row.className).not.toContain('flex-wrap');
    expect(row.className).toContain('@max-[22rem]:flex-col');
    const value = row.lastElementChild as HTMLElement;
    expect(value.className).toContain('@max-[22rem]:min-w-0');
    expect(value.className).not.toContain('@max-[21rem]:min-w-0');
  });

  it('EntityFields прокидывает порог в строки полей', () => {
    const { container } = render(
      <EntityFields
        defs={[{ key: 'k', icon: null, label: 'Метка', render: () => 'значение' }]}
        storageKey="nodus-test-fields"
        stackBelow="22rem"
      />,
    );
    const row = container.querySelector('.flex-nowrap') as HTMLElement | null;
    expect(row?.className).toContain('@max-[22rem]:flex-col');
  });
});
