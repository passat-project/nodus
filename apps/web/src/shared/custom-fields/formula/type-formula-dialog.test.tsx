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
});
