import { describe, expect, it } from 'vitest';
import {
  checkFormulaShape,
  customFieldKey,
  folderActionDefSchema,
  folderIndicatorDefSchema,
  workflowRuleSchema,
  type FormulaNode,
} from '@nodus/contracts';
import { evaluate, inferType, type FormulaRegistryMeta } from '@nodus/formula-engine';

import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs, resolveCatalogRefs } from './catalog-refs.js';
import { KIT_NODE_KIND_CATALOG } from './system-catalog-kit-folder.js';
import {
  KIT_SEED_EXISTING_IDS,
  KIT_SEED_FIELD_IDS,
  KIT_SEED_INDICATOR_IDS,
} from './system-catalog-kit-ids.js';
import {
  CHG_PROCESS_TYPE,
  KIT_CATALOG_PROCESS_TYPES,
  KIT_PROCESS_TYPE,
} from './system-catalog-kit.js';

const TYPE_KIT_ID = '99990000-0000-4000-8000-000000000000';
const TYPE_CHG_ID = '99990000-0000-4000-8000-000000000001';
const FIELD_NUMBERS = new Map<string, number>([
  [KIT_SEED_FIELD_IDS.file, 201],
  [KIT_SEED_FIELD_IDS.revision, 202],
  [KIT_SEED_FIELD_IDS.reasonCode, 203],
  [KIT_SEED_FIELD_IDS.bookRow, 207],
  [KIT_SEED_FIELD_IDS.changeNumber, 208],
]);

const FORMULA_META: FormulaRegistryMeta = {
  byNumber: new Map([
    [202, { number: 202, type: 'counter', name: 'Изм.' }],
    [207, { number: 207, type: 'registry_row', name: 'Строка книги' }],
    [208, { number: 208, type: 'counter', name: 'Номер изменения' }],
  ]),
};

/** Тесты посева Б10 «Комплект» (#557): маршруты, формулы, вид папки и идемпотентность «засева один раз». */
describe('Посев Б10 «Комплект» (#557)', () => {
  const refs = createCatalogRefs({
    workflowCode: 'task.chg',
    stages: new Map(),
    transitions: new Map(),
    templates: new Map([['chg/create', catalogUuid('chg', 'template', 'create')]]),
    types: new Map([
      ['kit', TYPE_KIT_ID],
      ['chg', TYPE_CHG_ID],
    ]),
    fieldNumbers: FIELD_NUMBERS,
    foreignTransition: async () => null,
  });

  it('маршруты «Разработка комплекта» и «Изменение» содержат 10 стадий, resultIssued и readOnlyFields', () => {
    expect(KIT_PROCESS_TYPE.name).toBe('Разработка комплекта');
    expect(CHG_PROCESS_TYPE.name).toBe('Изменение');
    expect(KIT_CATALOG_PROCESS_TYPES).toHaveLength(2);
    for (const { workflow } of KIT_CATALOG_PROCESS_TYPES) {
      expect(workflow.stages.map((s) => s.code)).toEqual([
        'in_development',
        'skeleton_ready',
        'sent_for_review',
        'remarks_received',
        'agreed',
        'sent_to_print',
        'handed_over',
        'state_review',
        'finished',
        'cancelled',
      ]);
      const byCode = new Map(workflow.stages.map((s) => [s.code, s]));
      expect(byCode.get('agreed')?.resultIssued).toBeUndefined();
      expect(byCode.get('sent_to_print')?.resultIssued).toBe(true);
      expect(byCode.get('sent_to_print')?.readOnlyFields).toContain(
        customFieldKey(KIT_SEED_FIELD_IDS.file),
      );
      expect(byCode.get('cancelled')?.resultIssued).toBeUndefined();
      // Завершение выпуска разрешено только из выданных стадий (`sent_to_print`, `handed_over`, `state_review`)
      // и только для owners (никаких `from: null` с ИЛИ-условием).
      expect(
        workflow.transitions.some(
          (t) => t.code === 'close_from_print' && t.from === 'sent_to_print',
        ),
      ).toBe(true);
      expect(
        workflow.transitions.some(
          (t) => t.code === 'close_from_handed_over' && t.from === 'handed_over',
        ),
      ).toBe(true);
      expect(workflow.transitions.some((t) => t.code === 'close_issued')).toBe(false);
      expect(workflow.transitions.some((t) => t.code === 'cancel')).toBe(true);
    }
  });

  it('правило «Заменена», titleFormula и формула «Номер в книге» валидны и лениво безопасны', async () => {
    const chgWf = KIT_CATALOG_PROCESS_TYPES.find((x) => x.workflow.code === 'task.chg')!.workflow;
    const rawRule = chgWf.rules?.[0];
    expect(rawRule?.code).toBe('replaced');
    const resolvedRule = workflowRuleSchema.parse({
      id: catalogUuid('task.chg', 'rule', rawRule!.code),
      name: rawRule!.name,
      ownerId: null,
      event: await resolveCatalogRefs(rawRule!.event, refs),
      conditions: await resolveCatalogRefs(rawRule!.conditions ?? [], refs),
      steps: await resolveCatalogRefs(rawRule!.steps ?? [], refs),
      onAutomation: true,
      enabled: true,
    });
    expect(resolvedRule.event).toEqual({ kind: 'result_issued' });

    const titleAst = (await resolveCatalogRefs(
      CHG_PROCESS_TYPE.creationForm!.titleFormula,
      refs,
    )) as FormulaNode;
    expect(checkFormulaShape(titleAst, 'task')).toEqual([]);
    expect(inferType(titleAst, FORMULA_META).issues).toEqual([]);
    const titleEval = evaluate(titleAst, {
      single: (src) =>
        src.kind === 'self'
          ? { value: (n) => (n === 202 ? '1' : null) }
          : src.kind === 'folder_nearest' && src.kindId === KIT_SEED_EXISTING_IDS.kitNodeKind
            ? { value: () => null, system: (k) => (k === 'name' ? 'ОВ1.1' : null) }
            : null,
      select: () => [],
    });
    expect(titleEval).toEqual({ value: 'Изм. 1 — ОВ1.1', error: null });

    const bookNumBinding = CHG_PROCESS_TYPE.fieldBindings!.find(
      (b) => b.fieldId === KIT_SEED_FIELD_IDS.bookNumberOnTask,
    )!;
    const bookAst = (await resolveCatalogRefs(bookNumBinding.defaultFormula, refs)) as FormulaNode;
    expect(checkFormulaShape(bookAst, 'task')).toEqual([]);
    expect(inferType(bookAst, FORMULA_META).issues).toEqual([]);

    // Без заполненной ссылки «Строка книги» ленивый if возвращает "" без ошибки source_unavailable.
    expect(
      evaluate(bookAst, {
        single: (src) => (src.kind === 'self' ? { value: () => null } : null),
        select: () => [],
      }),
    ).toEqual({ value: '', error: null });

    // При заполненной ссылке «Строка книги» подтягивается номер «01-26».
    expect(
      evaluate(bookAst, {
        single: (src) =>
          src.kind === 'self'
            ? { value: (n) => (n === 207 ? 'row-1' : null) }
            : src.kind === 'ref_field' && src.field === 207
              ? { value: (n) => (n === 208 ? '01-26' : null) }
              : null,
        select: () => [],
      }),
    ).toEqual({ value: '01-26', error: null });
  });

  it('вид папки «Комплект» валиден по контракту (7 показателей, 2 действия, шаблон подписи)', async () => {
    const indicators = (await resolveCatalogRefs(KIT_NODE_KIND_CATALOG.indicators!, refs)).map(
      (i) => folderIndicatorDefSchema.parse(i),
    );
    const actions = (await resolveCatalogRefs(KIT_NODE_KIND_CATALOG.actions!, refs)).map((a) =>
      folderActionDefSchema.parse(a),
    );
    expect(indicators).toHaveLength(7);
    // Показатели статуса комплекта учитывают только выпуски («Разработка комплекта» и «Изменение»).
    const mainWork = indicators.find((i) => i.id === KIT_SEED_INDICATOR_IDS.mainWork);
    expect(mainWork?.source.kind === 'folder_tasks' && mainWork.source.typeIds).toEqual([
      TYPE_KIT_ID,
      TYPE_CHG_ID,
    ]);
    expect(actions.map((a) => a.name)).toEqual(['Внести изменения', 'Передать по накладной']);
    expect(KIT_NODE_KIND_CATALOG.titleFormula).toContain(KIT_SEED_INDICATOR_IDS.issuedRevision);
  });
});
