import { useState, type ReactNode } from 'react';
import type {
  CustomFieldBindings,
  CustomFieldDefinition,
  FormulaHostKind,
  FormulaNode,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useNodeKinds } from '../../../../shared/api/node-kinds.js';
import { useProjectTypes } from '../../../../shared/api/projects-list.js';
import { useRegistries } from '../../../../shared/registries/api/registries-api.js';
import { useResourceTypes } from '../../../../shared/calendar/calendar-api.js';
import { calendarAvailable } from '../../../../shared/api/calendar-available.js';
import { useProcessTypes } from '../../api/automation-api.js';
import { BindingFormulaDialog } from './binding-formula-dialog.js';
import { Group, Mark, type DescribeTarget, type Target } from './field-usage-group.js';

export type { DescribeTarget, TargetNote } from './field-usage-group.js';

/**
 * «Где используется» окна атрибута (#631, Р11): галочки модулей с
 * раскрытием до конкретных типов и видов. Та же привязка видна и ставится
 * из формы типа или вида — механизм один (Р3). Глобальная переменная
 * привязок не имеет — пикер скрыт (Р7).
 */

export function FieldUsagePicker({
  definition,
  bindings,
  bindingFormulas,
  onBindingFormulasChange,
  disabled,
  allowFormulas = true,
  describeTarget,
  targetAction,
  hint,
  onlyGroups,
  employeeCardBlocked = false,
  onChange,
}: {
  /** Элемент справа в строке ОТМЕЧЕННОЙ цели (счётчик: способ выдачи
   *  номера — выпадающий список, #630); клик по нему выбор не меняет. */
  targetAction?: (group: FormulaHostKind, targetId: string) => ReactNode;
  /** Показать только эти модули (счётчик: номер выдаёт кнопка маршрута —
   *  маршруты есть только у задач и писем). */
  onlyGroups?: readonly FormulaHostKind[];
  definition: CustomFieldDefinition | null;
  bindings: CustomFieldBindings;
  bindingFormulas: Record<string, FormulaNode>;
  onBindingFormulasChange: (formulas: Record<string, FormulaNode>) => void;
  disabled: boolean;
  /** Counter получает значение по кнопке процесса, а не из формулы места (#630). */
  allowFormulas?: boolean;
  /** Подпись под целью (счётчик: кто выдаёт, совместимость). */
  describeTarget?: DescribeTarget;
  /** Подсказка под пикером вместо общей. */
  hint?: string;
  /** Счётчик: «Карточка сотрудника» недоступна (номер выдаёт место-запись). */
  employeeCardBlocked?: boolean;
  onChange: (bindings: CustomFieldBindings) => void;
}) {
  const [formulaTarget, setFormulaTarget] = useState<{
    target: Target;
    hostKind: FormulaHostKind;
  } | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Архивные цели включаются, только если уже стоят в привязках (#646):
  // иначе их нельзя ни увидеть, ни снять, а сохранение полного набора
  // упирается в запрет привязки к архиву. Новую привязку к архиву не
  // предлагаем — сервер её по-прежнему отклоняет.
  const { data: processTypes } = useProcessTypes('include');
  const { data: projectTypes } = useProjectTypes(true);
  const { data: nodeKinds } = useNodeKinds();
  const { data: registries } = useRegistries({ includeArchived: true });
  const { data: resourceTypes } = useResourceTypes({
    includeArchived: true,
    enabled: calendarAvailable(),
  });

  const label = (name: string, archived: boolean) =>
    archived ? `${name} (${ui.customFields.bind.archived})` : name;
  const taskTypes: Target[] = (processTypes ?? [])
    .filter(
      (type) =>
        type.category === 'task' && (!type.archivedAt || bindings.processTypeIds.includes(type.id)),
    )
    .map((type) => ({ id: type.id, name: label(type.name, type.archivedAt !== null) }));
  const letterTypes: Target[] = (processTypes ?? [])
    .filter(
      (type) =>
        type.category === 'letter' &&
        (!type.archivedAt || bindings.processTypeIds.includes(type.id)),
    )
    .map((type) => ({ id: type.id, name: label(type.name, type.archivedAt !== null) }));
  const types: Target[] = (projectTypes ?? [])
    .filter((type) => type.archivedAt === null || bindings.projectTypeIds.includes(type.id))
    .map((type) => ({ id: type.id, name: label(type.name, type.archivedAt !== null) }));
  const kinds: Target[] = (nodeKinds ?? [])
    .filter((kind) => !kind.archivedAt || bindings.nodeKindIds.includes(kind.id))
    .map((kind) => ({
      id: kind.id,
      name: label(kind.name, Boolean(kind.archivedAt)),
    }));
  // Архивные реестры показываем, только если атрибут уже привязан к ним (как у типов проектов).
  const registryTargets: Target[] = (registries ?? [])
    .filter((reg) => reg.archivedAt === null || bindings.registryIds.includes(reg.id))
    .map((reg) => ({ id: reg.id, name: label(reg.name, reg.archivedAt !== null) }));
  const resourceTypeTargets: Target[] = (resourceTypes ?? [])
    .filter((type) => type.archivedAt === null || bindings.resourceTypeIds.includes(type.id))
    .map((type) => ({ id: type.id, name: label(type.name, type.archivedAt !== null) }));

  const toggleList = (
    current: string[],
    all: readonly Target[],
    groupKey: FormulaHostKind | 'resource_type',
  ): string[] => {
    const set = new Set(current);
    // При «выбрать все» пропускаем заблокированные цели; уже выбранные остаются снимаемыми.
    const selectable = all.filter(
      (target) =>
        set.has(target.id) ||
        !describeTarget ||
        groupKey === 'resource_type' ||
        describeTarget(groupKey, target.id, false)?.blocked !== true,
    );
    if (selectable.length === 0) return current;
    const chosen = selectable.filter((target) => set.has(target.id)).length;
    const selectAll = chosen !== selectable.length;
    for (const target of selectable) {
      if (selectAll) set.add(target.id);
      else set.delete(target.id);
    }
    return [...set];
  };

  const toggleOne = (current: string[], id: string): string[] =>
    current.includes(id) ? current.filter((x) => x !== id) : [...current, id];

  const groups: Array<{
    key: FormulaHostKind | 'resource_type';
    label: string;
    targets: readonly Target[];
    selected: string[];
    list: 'processTypeIds' | 'projectTypeIds' | 'nodeKindIds' | 'registryIds' | 'resourceTypeIds';
    formulasAllowed: boolean;
  }> = [
    {
      key: 'task',
      label: ui.customFields.bind.groupTaskTypes,
      targets: taskTypes,
      selected: bindings.processTypeIds.filter((id) => taskTypes.some((t) => t.id === id)),
      list: 'processTypeIds',
      formulasAllowed: true,
    },
    {
      key: 'letter',
      label: ui.customFields.bind.groupLetterTypes,
      targets: letterTypes,
      selected: bindings.processTypeIds.filter((id) => letterTypes.some((t) => t.id === id)),
      list: 'processTypeIds',
      formulasAllowed: true,
    },
    {
      key: 'project',
      label: ui.customFields.bind.groupProjectTypes,
      targets: types,
      selected: bindings.projectTypeIds,
      list: 'projectTypeIds',
      formulasAllowed: true,
    },
    {
      key: 'node',
      label: ui.customFields.bind.groupNodeKinds,
      targets: kinds,
      selected: bindings.nodeKindIds,
      list: 'nodeKindIds',
      formulasAllowed: true,
    },
    {
      key: 'registry_row',
      label: ui.registries.tab,
      targets: registryTargets,
      selected: bindings.registryIds,
      list: 'registryIds',
      formulasAllowed: true,
    },
    ...(calendarAvailable()
      ? [
          {
            key: 'resource_type' as const,
            label: ui.customFields.bind.groupResourceTypes,
            targets: resourceTypeTargets,
            selected: bindings.resourceTypeIds,
            list: 'resourceTypeIds' as const,
            formulasAllowed: false,
          },
        ]
      : []),
  ];
  const shown = onlyGroups
    ? groups.filter((group) => group.key !== 'resource_type' && onlyGroups.includes(group.key))
    : groups;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-col gap-1.5">
        {shown.map((group) => (
          <Group
            key={group.key}
            label={group.label}
            targets={group.targets}
            selected={new Set(group.selected)}
            expanded={expanded[group.key] ?? false}
            onToggleExpand={() =>
              setExpanded((current) => ({ ...current, [group.key]: !current[group.key] }))
            }
            onToggleAll={() =>
              onChange({
                ...bindings,
                [group.list]: toggleList(bindings[group.list], group.targets, group.key),
              })
            }
            onToggleOne={(id) =>
              onChange({ ...bindings, [group.list]: toggleOne(bindings[group.list], id) })
            }
            disabled={disabled}
            allowFormulas={allowFormulas && group.formulasAllowed}
            onEditFormula={(target) => {
              if (group.key !== 'resource_type') {
                setFormulaTarget({ target, hostKind: group.key });
              }
            }}
            describe={
              describeTarget && group.key !== 'resource_type'
                ? (targetId, on) => describeTarget(group.key as FormulaHostKind, targetId, on)
                : undefined
            }
            action={
              targetAction && group.key !== 'resource_type'
                ? (targetId) => targetAction(group.key as FormulaHostKind, targetId)
                : undefined
            }
          />
        ))}
      </div>
      {/* Последняя строка «Где используется» — «Карточка сотрудника» (#814):
          место без цели и без раскрытия; значение у каждого сотрудника своё. */}
      <div
        className={cn(
          'rounded-lg border border-input transition-colors',
          !(disabled || employeeCardBlocked) && 'hover:bg-accent/40',
        )}
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={bindings.employeeCard}
          disabled={disabled || employeeCardBlocked}
          title={employeeCardBlocked ? ui.customFields.bind.employeeCounter : undefined}
          onClick={() => onChange({ ...bindings, employeeCard: !bindings.employeeCard })}
          className={cn(
            'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left',
            (disabled || employeeCardBlocked) && 'cursor-not-allowed opacity-60',
          )}
        >
          <Mark state={bindings.employeeCard ? 'on' : 'off'} />
          <span className="min-w-0 flex-1 truncate text-sm text-secondary-foreground">
            {ui.customFields.bind.employeeCard}
          </span>
        </button>
      </div>
      <p className="text-xs break-words text-muted-foreground">
        {hint ?? ui.customFields.bind.usageHint}
      </p>
      {allowFormulas && formulaTarget && definition ? (
        <BindingFormulaDialog
          targetId={formulaTarget.target.id}
          hostKind={formulaTarget.hostKind}
          definition={definition}
          initial={bindingFormulas[formulaTarget.target.id] ?? null}
          onSave={(ast) => {
            const next = { ...bindingFormulas };
            if (ast) next[formulaTarget.target.id] = ast;
            else delete next[formulaTarget.target.id];
            onBindingFormulasChange(next);
          }}
          onClose={() => setFormulaTarget(null)}
        />
      ) : null}
    </div>
  );
}
