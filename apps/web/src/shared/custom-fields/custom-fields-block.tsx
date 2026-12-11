import { Lock } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import type {
  CustomFieldFormulas,
  CustomFieldModule,
  CustomFieldRef,
  CustomFieldValue,
  CustomFieldValues,
  TaskFieldLock,
} from '@nodus/contracts';
import { customFieldKey, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { TaskLockBadge } from '../forms/field-lock-ui.js';
import { FieldRow } from '../ui/entity-fields.js';
import { CounterAssignmentHint } from './counter-assignment-hint.js';
import { CustomFieldTypeIcon } from './field-type-icon.js';
import { FormulaCell } from './formula/formula-cell.js';
import type { FormulaHost } from './formula/formula-api.js';
import type { FormulaHostContext } from './formula/formula-editor.js';
import { definitionsForTarget } from './module-target.js';
import { useCustomFieldDefinitions } from './queries.js';
import { CustomFieldEditor } from './value-editor.js';

/**
 * Блок «Атрибуты» карточки сущности (#431/#631): сетка строк той же
 * грамматики, что `EntityFields` (иконка + моно-метка w-44 + значение,
 * 1→2 колонки по @container), правка по месту. Многострочный текст — на
 *  всю ширину сетки, как описание. Показываются атрибуты, привязанные
 *  к типу/виду сущности («Где используется», Р3); настройка — только во
 *  вкладке «Атрибуты» «Автоматизации». Нет атрибутов — блока нет;
 *  загрузка — два скелета; ошибка — строка с повтором. Значения правит
 *  вызывающий (оптимистично, I4).
 *
 *  С `host` (#632) ячейка получает формульный режим: значок fx, меню
 *  «Изменить формулу / Вписать значение / Убрать формулу / Как у типа»,
 *  бейдж ошибки и редактор формул.
 */
export function CustomFieldsBlock({
  module,
  targetId,
  values,
  refs,
  canEdit,
  onChange,
  host,
  hostContext,
  formulas,
  locks,
  readOnlyKeys,
  requiredKeys,
  title,
  className,
  heading,
  stackBelow,
}: {
  module: Exclude<CustomFieldModule, 'company'>;
  /** Тип процесса / тип проекта / вид папки: показываются только его
   *  атрибуты (Р3, «Где используется»); у модуля «Сотрудники» (#814)
   *  привязок нет — показываются все атрибуты сотрудников. */
  targetId?: string;
  values: CustomFieldValues;
  refs: readonly CustomFieldRef[];
  canEdit: boolean;
  onChange: (fieldId: string, value: CustomFieldValue | null, refs?: CustomFieldRef[]) => void;
  /** Запись-носитель формул (#632); без него блок работает как раньше. */
  host?: FormulaHost;
  hostContext?: FormulaHostContext;
  /** Состояние формульных ячеек из DTO (`customFieldFormulas`). */
  formulas?: CustomFieldFormulas;
  /** Замки полей задачи (#496): значок у метки и режим только для чтения. */
  locks?: readonly TaskFieldLock[];
  /** Поля «только чтение» на текущем статусе маршрута (без возможности обхода, #557). */
  readOnlyKeys?: readonly string[];
  /** Ключи (`cf.<uuid>`) обязательных полей записи из настроек типа — показывают `*` (#1441). */
  requiredKeys?: readonly string[];
  /** Заголовок группы по умолчанию: у записей — канонический «Атрибуты».
   *  Если передан `heading`, он заменяет и заголовок, и счётчик. */
  title?: string;
  /** Раскладка блока в карточке-потребителе (отступ от предыдущей группы,
   *  контейнер колонок): у профиля сотрудника своя ступень отступа. */
  className?: string;
  /** Чужой заголовок группы (карточка сотрудника, #814): её секции ведёт
   *  `ProfileSectionHeading` — в одной карточке не должно быть двух языков
   *  заголовков. Без пропа — канонический `NodeLabel` (записи, #431).
   *  `count` не задан в состояниях загрузки/ошибки, когда определений нет. */
  heading?: (count?: number) => ReactNode;
  /** Employee-профиль (#814): та же лестница строк, что у системных полей
   *  карточки (`FieldRow` stacked ниже 22rem контейнера). Записи (задачи/
   *  письма/проекты) проп не передают — их раскладка не меняется. */
  stackBelow?: '22rem';
}) {
  const query = useCustomFieldDefinitions(module);
  const label = title ?? ui.customFields.block.title;
  // Стабильный массив определений (A6-10): он уходит в `useFormulaEditor`
  // как `ownDefinitions` — зависимость `useMemo` дерева источников редактора.
  // Новая ссылка на каждый рендер блока пересобирала дерево целиком.
  const definitions = useMemo(
    () => definitionsForTarget(query.data, module, targetId),
    [query.data, module, targetId],
  );

  if (query.isLoading) {
    return (
      <section className={cn('mt-7 flex flex-col gap-2', className)}>
        {heading ? heading() : <NodeLabel label={label} />}
        <Skeleton className="h-8 w-full max-w-md" />
        <Skeleton className="h-8 w-full max-w-sm" />
      </section>
    );
  }

  if (query.isError) {
    return (
      <section className={cn('mt-7 flex flex-col gap-2', className)}>
        {heading ? heading() : null}
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>{ui.customFields.block.loadError}</span>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="rounded px-1 font-medium text-foreground underline-offset-2 hover:underline"
          >
            {ui.customFields.block.retry}
          </button>
        </span>
      </section>
    );
  }

  if (definitions.length === 0) return null;

  return (
    <section className={cn('mt-7', className)} data-slot="custom-fields-block">
      {heading ? (
        heading(definitions.length)
      ) : (
        <NodeLabel label={label} count={definitions.length} />
      )}
      <div className="mt-1 grid grid-cols-1 gap-x-12 gap-y-0.5 @min-[55rem]:grid-cols-2">
        {definitions.map((definition) => {
          const hintId = `cf-hint-${definition.id}`;
          const fieldKey = customFieldKey(definition.id);
          const lock = locks?.find((entry) => entry.key === fieldKey);
          const stageReadOnly = readOnlyKeys?.includes(fieldKey) ?? false;
          const fieldEditable = canEdit && !stageReadOnly && (!lock || lock.canEdit);
          const labelAddon = stageReadOnly ? (
            <span
              title={ui.tasks.stageReadOnlyBadge}
              aria-label={ui.tasks.stageReadOnlyBadge}
              className="inline-flex text-muted-foreground/70"
            >
              <Lock className="size-3" strokeWidth={1.75} />
            </span>
          ) : lock ? (
            <TaskLockBadge lock={lock} />
          ) : undefined;
          return (
            <FieldRow
              key={definition.id}
              icon={<CustomFieldTypeIcon type={definition.type} className="size-3.5" />}
              label={definition.name}
              required={requiredKeys?.includes(fieldKey)}
              labelAddon={labelAddon}
              hint={definition.hint}
              hintId={hintId}
              wide={definition.type === 'long_text'}
              stackedBelow={stackBelow === '22rem'}
            >
              {host && definition.type !== 'counter' ? (
                <FormulaCell
                  definition={definition}
                  host={host}
                  hostContext={hostContext ?? {}}
                  info={formulas?.[definition.id]}
                  value={values[definition.id]}
                  refs={refs}
                  canEdit={fieldEditable}
                  ownDefinitions={definitions}
                >
                  <CustomFieldEditor
                    definition={definition}
                    value={values[definition.id]}
                    refs={refs}
                    disabled={!fieldEditable}
                    variant="inline"
                    onCommit={(value, pickedRefs) => onChange(definition.id, value, pickedRefs)}
                  />
                </FormulaCell>
              ) : definition.type === 'counter' ? (
                /* Счётчик заморожен навсегда (#630, Р10): номер пишет только
                   движок — ни редактора значения, ни формулы, ни fx. */
                <div className="flex flex-col gap-0.5">
                  <CustomFieldEditor
                    definition={definition}
                    value={values[definition.id]}
                    refs={refs}
                    disabled
                    variant="inline"
                    onCommit={() => undefined}
                  />
                  {host && values[definition.id] ? (
                    <CounterAssignmentHint
                      fieldId={definition.id}
                      kind={host.kind}
                      hostId={host.id}
                    />
                  ) : null}
                </div>
              ) : (
                <CustomFieldEditor
                  definition={definition}
                  value={values[definition.id]}
                  refs={refs}
                  disabled={!fieldEditable}
                  variant="inline"
                  onCommit={(value, pickedRefs) => onChange(definition.id, value, pickedRefs)}
                />
              )}
              {definition.hint ? (
                <span id={hintId} className="sr-only">
                  {definition.hint}
                </span>
              ) : null}
            </FieldRow>
          );
        })}
      </div>
    </section>
  );
}
