// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DepartmentPickerField } from './department-picker-field.js';

vi.mock('../api/departments-list.js', () => ({
  useDepartmentTreeManagement: () => ({
    data: [
      {
        id: 'd1',
        name: 'Архитектурный отдел',
        isActive: true,
        headId: null,
        deputyIds: [],
        children: [
          {
            id: 'd2',
            name: 'Конструкторский отдел',
            isActive: true,
            headId: null,
            deputyIds: [],
            children: [],
          },
        ],
      },
      {
        id: 'd3',
        name: 'Архивный отдел',
        isActive: false,
        headId: null,
        deputyIds: [],
        children: [],
      },
    ],
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  flattenDepartments: (
    nodes: Array<{ id: string; name: string; isActive: boolean; children?: unknown[] }>,
    depth = 0,
  ): unknown[] =>
    nodes.flatMap((n) => [
      { id: n.id, name: n.name, depth, isActive: n.isActive, headId: null, deputyIds: [] },
      ...(Array.isArray(n.children)
        ? (
            n.children as Array<{
              id: string;
              name: string;
              isActive: boolean;
              children?: unknown[];
            }>
          ).map((c) => ({
            id: c.id,
            name: c.name,
            depth: depth + 1,
            isActive: c.isActive,
            headId: null,
            deputyIds: [],
          }))
        : []),
    ]),
}));

describe('DepartmentPickerField (#38)', () => {
  afterEach(() => cleanup());

  it('показывает плейсхолдер, ищет среди активных подразделений и выбирает отдел', () => {
    const onChange = vi.fn();
    render(
      <DepartmentPickerField
        value={null}
        placeholder="Выберите подразделение"
        ariaLabel="Подразделение"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Подразделение' });
    expect(trigger.textContent).toContain('Выберите подразделение');
    fireEvent.click(trigger);

    expect(screen.getByText('Архитектурный отдел')).toBeTruthy();
    expect(screen.getByText('Конструкторский отдел')).toBeTruthy();
    expect(screen.queryByText('Архивный отдел')).toBeNull();

    const search = screen.getByRole('textbox');
    fireEvent.change(search, { target: { value: 'Констр' } });
    expect(screen.queryByText('Архитектурный отдел')).toBeNull();
    fireEvent.click(screen.getByText('Конструкторский отдел'));

    expect(onChange).toHaveBeenCalledWith('d2');
  });

  it('в disabled-режиме рендерит выбранное подразделение без поповера', () => {
    render(
      <DepartmentPickerField
        value="d1"
        placeholder="Выберите подразделение"
        ariaLabel="Подразделение"
        disabled
        onChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Подразделение' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(trigger.textContent).toContain('Архитектурный отдел');
  });
});
