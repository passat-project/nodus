// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { CustomFieldDefinition, FormulaNode } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { EMPTY } = vi.hoisted(() => ({ EMPTY: [] as never[] }));
vi.mock('../../api/node-kinds.js', () => ({ useNodeKinds: () => ({ data: EMPTY }) }));
vi.mock('../queries.js', () => ({ useCustomFieldDefinitions: () => ({ data: EMPTY }) }));

import { TypeFormulaDialog } from './type-formula-dialog.js';

const DEPT_DEF = {
  id: '11111111-1111-4111-8111-111111111111',
  number: 15,
  name: 'Подразделение',
  type: 'department',
  settings: {},
} as unknown as CustomFieldDefinition;

const INITIAL_AST: FormulaNode = {
  kind: 'op',
  op: 'concat',
  args: [
    { kind: 'literal', value: 'Переработка · ' },
    { kind: 'system', source: { kind: 'self' }, entity: 'task', key: 'creator' },
    { kind: 'literal', value: ' · ' },
    { kind: 'field', source: { kind: 'self' }, number: 15 },
  ],
};

describe('TypeFormulaDialog: отображение исходной формулы при «Изменить»', () => {
  afterEach(cleanup);

  it('при открытии с initial через Radix Portal заполняет строку формулы с именами полей', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TypeFormulaDialog
          open
          hostKind="task"
          targetType="text"
          label="Название"
          ownDefinitions={[DEPT_DEF]}
          initial={INITIAL_AST}
          allowRelated
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const textbox = await screen.findByRole('textbox', { name: 'Формула' });
    await waitFor(() => {
      expect(textbox.textContent).toContain('Переработка ·');
      expect(textbox.textContent).toContain('Постановщик');
      expect(textbox.textContent).toContain('Подразделение');
    });
  });

  it('поддерживает переопределение заголовка и подсказок для условия ветки старта (#1808)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TypeFormulaDialog
          open
          hostKind="task"
          targetType="bool"
          label="Неполная ставка"
          dialogTitle="Условие ветки старта"
          dialogHint="Проверяется при создании задачи"
          dialogPreviewHint="Результат условия: «Истина» или «Ложь»"
          ownDefinitions={[DEPT_DEF]}
          initial={{ kind: 'literal', value: true }}
          allowCurrentUser
          removable={false}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Условие ветки старта')).toBeTruthy();
    expect(screen.getByText('Проверяется при создании задачи')).toBeTruthy();
    expect(screen.getByText('Результат условия: «Истина» или «Ложь»')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Убрать формулу' })).toBeNull();
  });

  it('исключает целевой definition.id из палитры собственных полей и блокирует прямую самоссылку', async () => {
    const SELF_DEF = {
      id: '22222222-2222-4222-8222-222222222222',
      number: 22,
      name: 'Итоговая сумма',
      type: 'number',
      settings: {},
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
    } as unknown as CustomFieldDefinition;
    const OTHER_DEF = {
      ...SELF_DEF,
      id: '33333333-3333-4333-8333-333333333333',
      number: 23,
      name: 'Базовая сумма',
    } as unknown as CustomFieldDefinition;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TypeFormulaDialog
          open
          hostKind="task"
          definition={SELF_DEF}
          ownDefinitions={[SELF_DEF, OTHER_DEF]}
          initial={{ kind: 'field', source: { kind: 'self' }, number: 22 }}
          onSave={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // В палитре «Свои поля» доступно соседнее поле, но не целевой атрибут.
    expect(await screen.findByRole('button', { name: 'Базовая сумма' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Итоговая сумма' })).toBeNull();
    // Самоссылка в формуле подсвечивается русской ошибкой cycle.
    expect(await screen.findByText('Формула не может ссылаться на само это поле')).toBeTruthy();
  });
});
