import type {
  ConditionPredicate,
  ConditionSubject,
  CustomFieldModule,
  CustomFieldType,
  ProcessCategory,
} from '@nodus/contracts';

/**
 * Вид записей общей выборки (#635, #1076): какие записи отбирает субъект —
 * от этого зависят атрибуты условия «Значение поля» (атрибуты задач, писем,
 * проектов или папок) и какие условия по записи вообще имеют смысл. Без
 * этого у «Самого проекта» и «Папок проекта» предлагались атрибуты задач, а
 * атрибут проекта редактор считал удалённым.
 */
export type RecordsModule = Extract<
  CustomFieldModule,
  'task' | 'letter' | 'project' | 'node' | 'registry'
>;

/** Тип атрибута-ссылки → вид записей, на которые он ссылается. */
const REF_FIELD_MODULE: Partial<Record<CustomFieldType, RecordsModule>> = {
  task: 'task',
  letter: 'letter',
  project: 'project',
  node: 'node',
  registry_row: 'registry',
};

export function recordsModuleOf(
  subject: ConditionSubject,
  category: ProcessCategory,
  refFieldType?: CustomFieldType,
): RecordsModule | null {
  switch (subject.kind) {
    case 'self':
      return category;
    case 'project':
      return 'project';
    case 'project_folders':
      return 'node';
    case 'replies':
      return 'letter';
    case 'registry_rows':
      return 'registry';
    case 'ref_field':
      return refFieldType ? (REF_FIELD_MODULE[refFieldType] ?? null) : null;
    case 'created_from_this':
      // Происхождение задачи (#635, #436): шаги создают задачи — множество
      // задач, атрибуты и условия по ним задачные.
      return 'task';
    case 'created_source':
      // Запись-источник (#635, #436) бывает задачей, письмом, проектом или
      // папкой — вид известен только при чтении. Как «поле-ссылка» с
      // неизвестным типом: условия не предлагаются, атрибуты задач соврали бы
      // для письма/проекта/папки.
      return null;
    default:
      return 'task';
  }
}

export const PREDICATE_KINDS = [
  'type_is',
  'type_in',
  'field',
  'stage_is',
  'system_state',
  'outcome',
  'result_issued',
] as const satisfies readonly ConditionPredicate['kind'][];

const PROJECT_PREDICATE_KINDS = [
  'type_is',
  'type_in',
  'field',
  'stage_is',
  'system_state',
  'outcome',
] as const satisfies readonly ConditionPredicate['kind'][];

/** Условия по записи, осмысленные у вида записей (#635, #856): у задач и писем —
 *  тип, поле, статус, группа, итог, «результат выдан»; у проекта — те же кроме
 *  «результат выдан»; у папок и реестров — значения полей (и показатели папок). */
export function predicateKindsOf(
  module: RecordsModule | null,
): readonly ConditionPredicate['kind'][] {
  if (module === 'task' || module === 'letter') return PREDICATE_KINDS;
  if (module === 'project') return PROJECT_PREDICATE_KINDS;
  return module ? ['field'] : [];
}

/** Собирает показатели видов папок для условий по папкам проекта (`ind.<uuid>`, #557). */
export function collectFolderIndicators(
  module: RecordsModule | null,
  subject: ConditionSubject,
  nodeKinds: readonly {
    id: string;
    name: string;
    indicators?: readonly { id: string; name: string }[];
  }[],
): { id: string; name: string }[] {
  if (module !== 'node') return [];
  const targetKindId = subject.kind === 'project_folders' ? subject.folderTypeId : undefined;
  const sourceKinds = targetKindId ? nodeKinds.filter((k) => k.id === targetKindId) : nodeKinds;
  const seen = new Set<string>();
  const list: { id: string; name: string }[] = [];
  for (const kind of sourceKinds) {
    for (const ind of kind.indicators ?? []) {
      if (seen.has(ind.id)) continue;
      seen.add(ind.id);
      list.push({ id: ind.id, name: targetKindId ? ind.name : `${kind.name} · ${ind.name}` });
    }
  }
  return list;
}
