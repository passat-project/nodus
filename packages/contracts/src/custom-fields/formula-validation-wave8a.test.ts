import { describe, expect, it } from 'vitest';

import {
  customFieldValueSchemaOf,
  normalizeCustomFieldValue,
  normalizeCustomFieldValues,
} from './custom-field-values.js';
import {
  checkFormulaShape,
  formulaAttributeNumbers,
  formulaRegistryIds,
} from './formula-validation.js';
import type { FormulaNode } from './formula.js';

const REG_A = '00000000-0000-4000-8000-000000000951';
const REG_B = '00000000-0000-4000-8000-000000000952';

/** Покрытие валидации AST ВПР (`registry_lookup`), извлечения ID и нормализации значений. */
describe('formula-validation & custom-field-values (Wave 8A)', () => {
  it('извлекает номера атрибутов и registryId из вложенных узлов registry_lookup и aggregate', () => {
    const ast: FormulaNode = {
      kind: 'op',
      op: 'add',
      args: [
        {
          kind: 'registry_lookup',
          registryId: REG_A,
          mode: 'interval',
          lookup: {
            kind: 'registry_lookup',
            registryId: REG_B,
            mode: 'exact',
            lookup: { kind: 'field', source: { kind: 'self' }, number: 1 },
            matchAttr: 2,
            returnAttr: 3,
          },
          matchAttr: 4,
          upperAttr: 5,
          returnAttr: 6,
        },
        {
          kind: 'aggregate',
          fn: 'count',
          from: { kind: 'related', selector: { kind: 'subtasks' } },
          filter: {
            kind: 'op',
            op: 'eq',
            args: [
              {
                kind: 'registry_lookup',
                registryId: REG_A,
                mode: 'exact',
                lookup: { kind: 'literal', value: 'x' },
                matchAttr: 7,
                returnAttr: 8,
              },
              { kind: 'literal', value: 'y' },
            ],
          },
        },
      ],
    };
    expect(formulaAttributeNumbers(ast)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(formulaRegistryIds(ast).sort()).toEqual([REG_A, REG_B]);
  });

  it('разрешает scope=project на project и отклоняет некорректные scope=folder и upperAttr в registry_lookup', () => {
    const projectScopeOnProject = checkFormulaShape(
      {
        kind: 'registry_lookup',
        registryId: REG_A,
        mode: 'exact',
        scope: 'project',
        lookup: { kind: 'literal', value: 1 },
        matchAttr: 1,
        returnAttr: 2,
      },
      'project',
    );
    expect(projectScopeOnProject).toEqual([]);

    const badScopeFolderOnProject = checkFormulaShape(
      {
        kind: 'registry_lookup',
        registryId: REG_A,
        mode: 'exact',
        scope: 'folder',
        lookup: { kind: 'literal', value: 1 },
        matchAttr: 1,
        returnAttr: 2,
      },
      'project',
    );
    expect(badScopeFolderOnProject.some((i) => i.code === 'source_forbidden')).toBe(true);

    const badScopeFolder = checkFormulaShape(
      {
        kind: 'registry_lookup',
        registryId: REG_A,
        mode: 'exact',
        scope: 'folder',
        lookup: { kind: 'literal', value: 1 },
        matchAttr: 1,
        returnAttr: 2,
      },
      'letter',
    );
    expect(badScopeFolder.some((i) => i.code === 'source_forbidden')).toBe(true);

    const missingUpper = checkFormulaShape(
      {
        kind: 'registry_lookup',
        registryId: REG_A,
        mode: 'interval',
        lookup: { kind: 'literal', value: 1 },
        matchAttr: 1,
        returnAttr: 2,
      },
      'task',
    );
    expect(missingUpper.some((i) => i.code === 'ast_invalid')).toBe(true);

    const extraUpper = checkFormulaShape(
      {
        kind: 'registry_lookup',
        registryId: REG_A,
        mode: 'exact',
        lookup: { kind: 'literal', value: 1 },
        matchAttr: 1,
        upperAttr: 3,
        returnAttr: 2,
      },
      'task',
    );
    expect(extraUpper.some((i) => i.code === 'ast_invalid')).toBe(true);
  });

  it('normalizeCustomFieldValue/Values обрезает пробелы у text/long_text/link и пропускает невалидные', () => {
    expect(normalizeCustomFieldValue({ type: 'text', settings: {} }, '  привет  ')).toBe('привет');
    expect(normalizeCustomFieldValue({ type: 'number', settings: {} }, 42)).toBe(42);
    expect(
      normalizeCustomFieldValues([{ id: 'f1', type: 'text', settings: {} }], {
        f1: '  abc  ',
        unknown: '  keep  ',
      }),
    ).toEqual({ f1: 'abc', unknown: '  keep  ' });

    // Год 0000 запрещён в date и datetime (PG SQLSTATE 22008).
    const dateSchema = customFieldValueSchemaOf({ type: 'date', settings: {} });
    const dtSchema = customFieldValueSchemaOf({ type: 'datetime', settings: {} });
    expect(dateSchema.safeParse('0000-01-01').success).toBe(false);
    expect(dateSchema.safeParse('2026-06-15').success).toBe(true);
    expect(dtSchema.safeParse('0000-01-01T00:00:00Z').success).toBe(false);
    expect(dtSchema.safeParse('2026-06-15T10:00:00Z').success).toBe(true);
  });
});
