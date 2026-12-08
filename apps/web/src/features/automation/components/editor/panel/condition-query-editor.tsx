import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import type {
  ConditionPredicate,
  ConditionQuery,
  ConditionSubject,
  ConditionSubjectKind,
  ProcessCategory,
} from '@nodus/contracts';
import {
  CONDITION_LIMITS,
  CONDITION_SUBJECTS_BY_CATEGORY,
  bindingsOf,
  customFieldKey,
  indicatorFieldKey,
  ui,
} from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useNodeKinds } from '../../../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../../../shared/api/projects-list.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { workflowDetailOptions } from '../../../../../shared/workflow/workflow-api.js';
import { useProcessTypes } from '../../../api/automation-api.js';
import {
  collectFolderIndicators,
  predicateKindsOf,
  recordsModuleOf,
} from '../../../model/condition-records.js';
import {
  addPredicate,
  removePredicateAt,
  setQuantifier,
  withPredicateAt,
  withSubject,
} from '../../../model/condition-rules.js';
import { AddRuleMenu, PhraseRow } from './condition-phrase.js';
import { ConditionPredicateRow } from './condition-predicate-row.js';
import { SubjectParams } from './condition-subject-params.js';

/** Атрибуты-ссылки (записи по ссылке из поля): типы, чьё значение — запись. */
const REF_FIELD_TYPES = new Set(['task', 'letter', 'node', 'project', 'registry_row']);

/**
 * Конструктор общей выборки (#635, unified-model §7) строками фразы (#1076):
 * «Какие записи [субъект + параметры] → Где [условия по записи, И] →
 * Сколько [квантор]». Один редактор у условий (прячут кнопку) и проверок
 * (не пускают). Субъекты — по категории маршрута; атрибуты и виды условий —
 * по виду записей выборки (`recordsModuleOf`): у «Самого проекта» — атрибуты
 * проекта, у «Папок проекта» — атрибуты папок. Рендерит строки `PhraseRow`
 * — сетку `PhraseGrid` задаёт карточка правила.
 */
export function ConditionQueryRows({
  query,
  category,
  typeId,
  readOnly,
  subjects,
  hideQuantifier = false,
  onChange,
}: {
  query: ConditionQuery;
  category: ProcessCategory;
  /** Тип маршрута: поле-ссылка выбирается из привязанных к нему атрибутов. */
  typeId?: string;
  readOnly: boolean;
  /** Сужение субъектов (выборка шага #634 — только то, что шаг умеет менять). */
  subjects?: readonly ConditionSubjectKind[];
  /** Выборка шага (#634): «сколько» не спрашивается — шаг берёт все подошедшие. */
  hideQuantifier?: boolean;
  onChange: (query: ConditionQuery) => void;
}) {
  const t = ui.automation.condition;
  const s = ui.automation.settings;
  // Живые типы задач/писем, проектов и папок (архив фильтрует сервер).
  const typesQuery = useProcessTypes();
  const projectTypesQuery = useProjectTypes();
  const nodeKindsQuery = useNodeKinds();
  const { data: ownDefinitions = [] } = useCustomFieldDefinitions(category);
  const nodeKinds = useMemo(
    () => (nodeKindsQuery.data ?? []).filter((kind) => kind.archivedAt === null),
    [nodeKindsQuery.data],
  );
  const refFields = ownDefinitions.filter(
    (definition) =>
      REF_FIELD_TYPES.has(definition.type) &&
      (!typeId ||
        (category === 'project'
          ? bindingsOf(definition).projectTypeIds.includes(typeId)
          : bindingsOf(definition).processTypeIds.includes(typeId))),
  );
  const subjectField = query.subject.kind === 'ref_field' ? query.subject.field : null;
  const refFieldDef = ownDefinitions.find((d) => customFieldKey(d.id) === subjectField);
  const module = recordsModuleOf(query.subject, category, refFieldDef?.type);
  const kinds = predicateKindsOf(module);
  const { data: moduleDefinitions = [] } = useCustomFieldDefinitions(module ?? category);
  // Для реестра сужаем список полей до колонок выбранного реестра (#636).
  const targetRegistryId =
    query.subject.kind === 'registry_rows'
      ? query.subject.registryId
      : refFieldDef?.type === 'registry_row'
        ? (refFieldDef.settings.registryId ?? '')
        : null;
  const definitions = useMemo(
    () =>
      module === 'registry'
        ? targetRegistryId
          ? moduleDefinitions.filter((d) => d.bindings.registryIds.includes(targetRegistryId))
          : []
        : moduleDefinitions,
    [module, moduleDefinitions, targetRegistryId],
  );
  // Показатели видов папок для условий по папкам проекта (`ind.<uuid>`, #557).
  const folderIndicators = useMemo(
    () => collectFolderIndicators(module, query.subject, nodeKinds),
    [module, query.subject, nodeKinds],
  );
  const types = useMemo(
    () =>
      module === 'project'
        ? (projectTypesQuery.data ?? []).map((type) => ({
            id: type.id,
            name: type.name,
            workflowId: type.workflowId,
          }))
        : (typesQuery.data ?? []).filter((type) => type.category === module),
    [typesQuery.data, projectTypesQuery.data, module],
  );

  // Стадии для «Статус»: активные маршруты типов из «Тип записи» ЭТОЙ
  // выборки — статус выбирают по типу (публикация: stage_is требует type_is).
  const typeIsIds = query.where.flatMap((p) =>
    p.kind === 'type_is' && p.typeId
      ? [p.typeId]
      : p.kind === 'type_in'
        ? p.typeIds.filter(Boolean)
        : [],
  );
  const typeById = useMemo(() => new Map(types.map((type) => [type.id, type])), [types]);
  const stageWorkflows = useQueries({
    queries: typeIsIds.map((id) => workflowDetailOptions(typeById.get(id)?.workflowId ?? '')),
  });
  const stagesByType = new Map<string, { id: string; name: string }[]>();
  typeIsIds.forEach((id, index) => {
    const detail = stageWorkflows[index]?.data;
    if (detail)
      stagesByType.set(
        id,
        detail.document.stages.map(({ id: sid, name }) => ({ id: sid, name })),
      );
  });

  const changeSubject = (kind: ConditionSubjectKind) => {
    if (kind === query.subject.kind) return;
    let subject: ConditionSubject;
    switch (kind) {
      case 'relations':
        subject = { kind, relation: 'relates', direction: 'both' };
        break;
      case 'folder_type_tasks':
        subject = { kind, folderTypeId: nodeKinds[0]?.id ?? '' };
        break;
      case 'ref_field':
        subject = { kind, field: customFieldKey(refFields[0]!.id) };
        break;
      case 'registry_rows':
        subject = { kind, registryId: '', scope: 'project' };
        break;
      default:
        subject = { kind };
    }
    const nextType = kind === 'ref_field' ? refFields[0]?.type : undefined;
    const nextModule = recordsModuleOf(subject, category, nextType);
    onChange(withSubject(query, subject, nextModule !== module));
  };

  /** Частичная правка параметров субъекта (вид связи, тип папки, поле, реестр). */
  const patchSubject = (patch: Record<string, unknown>) => {
    const subject = { ...query.subject, ...patch } as ConditionSubject;
    const nextRefDef =
      subject.kind === 'ref_field'
        ? ownDefinitions.find((d) => customFieldKey(d.id) === subject.field)
        : undefined;
    const nextRegistryId =
      subject.kind === 'registry_rows'
        ? subject.registryId
        : nextRefDef?.type === 'registry_row'
          ? (nextRefDef.settings.registryId ?? '')
          : null;
    const changed =
      recordsModuleOf(subject, category, nextRefDef?.type) !== module ||
      nextRegistryId !== targetRegistryId;
    onChange(withSubject(query, subject, changed));
  };

  /** Заготовка условия вида: первый тип, первый атрибут, первый статус. */
  const make = (kind: ConditionPredicate['kind']): ConditionPredicate => {
    switch (kind) {
      case 'type_is':
        return { kind, typeId: types[0]?.id ?? '' };
      case 'type_in':
        return { kind, typeIds: types[0]?.id ? [types[0].id] : [] };
      case 'field': {
        const firstField = definitions[0]
          ? customFieldKey(definitions[0].id)
          : folderIndicators[0]
            ? indicatorFieldKey(folderIndicators[0].id)
            : customFieldKey('');
        return { kind, field: firstField, op: 'filled' };
      }
      case 'stage_is':
        return { kind, stageId: stagesByType.get(typeIsIds[0] ?? '')?.[0]?.id ?? '' };
      case 'system_state':
        return { kind, state: 'active' };
      case 'outcome':
        return { kind, outcome: 'success' };
      default:
        return { kind: 'result_issued' };
    }
  };

  const atLimit = query.where.length >= CONDITION_LIMITS.predicates;

  return (
    <>
      <PhraseRow label={s.rowSubject}>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Select
            value={query.subject.kind}
            disabled={readOnly}
            onValueChange={(kind) => changeSubject(kind as ConditionSubjectKind)}
          >
            <SelectTrigger className="w-64 min-w-0" aria-label={t.subject}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {CONDITION_SUBJECTS_BY_CATEGORY[category]
                .filter((kind) => subjects === undefined || subjects.includes(kind))
                .map((kind) => (
                  <SelectItem
                    key={kind}
                    value={kind}
                    disabled={kind === 'ref_field' && refFields.length === 0}
                    title={
                      kind === 'ref_field' && refFields.length === 0
                        ? t.subjectNoRefFields
                        : undefined
                    }
                  >
                    {t.subjects[kind]}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <SubjectParams
            subject={query.subject}
            nodeKinds={nodeKinds}
            refFields={refFields}
            readOnly={readOnly}
            patch={patchSubject}
          />
        </div>
      </PhraseRow>

      {kinds.length > 0 || query.where.length > 0 ? (
        <PhraseRow label={s.rowWhere}>
          {query.where.length === 0 ? (
            <span className="flex h-8 items-center text-sm text-muted-foreground">
              {s.rowWhereEmpty}
            </span>
          ) : null}
          {query.where.map((predicate, index) => (
            <ConditionPredicateRow
              key={`${predicate.kind}:${index}`}
              predicate={predicate}
              kinds={kinds}
              types={types}
              typeIsIds={typeIsIds}
              stagesByType={stagesByType}
              definitions={definitions}
              indicators={folderIndicators}
              readOnly={readOnly}
              make={make}
              onChange={(next) => onChange(withPredicateAt(query, index, next))}
              onRemove={() => onChange(removePredicateAt(query, index))}
            />
          ))}
          {readOnly || atLimit || kinds.length === 0 ? null : (
            <AddRuleMenu
              label={s.addPredicate}
              items={kinds.map((kind) => ({
                id: kind,
                label: t.predicates[kind],
                disabled:
                  (kind === 'stage_is' && typeIsIds.length === 0) ||
                  (kind === 'field' && definitions.length === 0 && folderIndicators.length === 0),
                title: kind === 'stage_is' && typeIsIds.length === 0 ? t.stageNeedsType : undefined,
                onSelect: () => onChange(addPredicate(query, make(kind))),
              }))}
            />
          )}
        </PhraseRow>
      ) : null}

      {hideQuantifier ? null : (
        <PhraseRow label={s.rowQuantifier}>
          <Select
            value={query.quantifier}
            disabled={readOnly}
            onValueChange={(quantifier) =>
              onChange(setQuantifier(query, quantifier as ConditionQuery['quantifier']))
            }
          >
            <SelectTrigger className="w-64 min-w-0" aria-label={t.quantifier}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {(['all', 'any', 'none'] as const).map((quantifier) => (
                <SelectItem key={quantifier} value={quantifier}>
                  {t.quantifiers[quantifier]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PhraseRow>
      )}
    </>
  );
}
