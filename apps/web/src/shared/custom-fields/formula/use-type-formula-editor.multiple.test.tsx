// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition, FormulaNode } from '@nodus/contracts';

const definitionsMock = vi.hoisted(() => ({
  data: [
    {
      id: 'f-users',
      number: 11,
      type: 'user',
      name: 'Согласующие',
      hint: null,
      settings: { multiple: true },
      dictionary: null,
      defaultValue: null,
      defaultRefs: [],
      companyValue: null,
      companyRefs: [],
      reportIndexed: false,
      isCompany: false,
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: false,
      },
      sortOrder: 0,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as CustomFieldDefinition,
  ],
}));

vi.mock('../queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: definitionsMock.data }),
}));
vi.mock('../../api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { useTypeFormulaEditor } from './use-type-formula-editor.js';

afterEach(cleanup);

describe('useTypeFormulaEditor: targetMultiple для множественных слотов (#1748)', () => {
  it('принимает list-формулу при targetType="user", targetMultiple=true (coexecutors/observers) и отклоняет при targetMultiple=false', async () => {
    const listAst: FormulaNode = { kind: 'field', number: 11, source: { kind: 'self' } };
    let multiEditor!: ReturnType<typeof useTypeFormulaEditor>;
    let singleEditor!: ReturnType<typeof useTypeFormulaEditor>;
    const onSaveMulti = vi.fn();

    function Harness({
      targetMultiple,
      capture,
      onSave,
    }: {
      targetMultiple: boolean;
      capture: (e: ReturnType<typeof useTypeFormulaEditor>) => void;
      onSave: (ast: FormulaNode | null) => void;
    }) {
      const e = useTypeFormulaEditor({
        open: true,
        hostKind: 'task',
        targetType: 'user',
        targetMultiple,
        ownDefinitions: definitionsMock.data,
        initial: listAst,
        onSave,
        onClose: vi.fn(),
      });
      capture(e);
      return <div ref={e.rootRef} contentEditable suppressContentEditableWarning />;
    }

    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <Harness
          targetMultiple
          capture={(e) => {
            multiEditor = e;
          }}
          onSave={onSaveMulti}
        />
        <Harness
          targetMultiple={false}
          capture={(e) => {
            singleEditor = e;
          }}
          onSave={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(multiEditor.parse.ast).toEqual(listAst));
    expect(multiEditor.issues).toEqual([]);
    await act(async () => {
      multiEditor.handleSave();
    });
    expect(onSaveMulti).toHaveBeenCalledWith(listAst);

    await waitFor(() => expect(singleEditor.issues.length).toBeGreaterThan(0));
    expect(singleEditor.issues[0]?.code).toBe('type_mismatch');
  });
});
