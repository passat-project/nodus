import type {
  CreationChip,
  CreationFieldKey,
  CustomFieldDefinition,
  CustomFieldType,
  FormulaNode,
} from '@nodus/contracts';
import { minDateAllowed, presetAllowed, requiredAllowed, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';
import { ListChecks, Paperclip, Settings2, Timer, type LucideIcon } from 'lucide-react';

import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import type { PreviewKind } from '../../../../../shared/forms/builder/builder-host.js';
import type { BuilderBlock } from '../../../../../shared/forms/builder/builder-model.js';
import { PreviewControl } from '../../../../../shared/forms/builder/preview-control.js';
import { SlotControl } from '../../../../../shared/tasks/task-create-fields.js';
import { PanelField, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import type { CreationExtra } from '../../../model/creation-builder.js';
import { initialPreset } from '../../../model/creation-form.js';

const b = ui.forms.builder;
const c = ui.automation.creation;

/** Виды полей стандартных слотов задач и писем — тем же контролом, что у живой формы. */
export const SYSTEM_PREVIEW: Readonly<Record<string, PreviewKind>> = {
  description: 'text',
  assignee: 'people',
  coexecutors: 'people',
  observers: 'people',
  deadline: 'date',
  priority: 'select',
  project: 'select',
  // Системные слоты формы создания письма (#464).
  counterparty: 'select',
  signer: 'select',
  replyTo: 'select',
  mainDocument: 'file',
  attachments: 'file',
  confidential: 'toggle',
};

export const CHIP_LABEL: Readonly<Record<CreationChip, string>> = {
  checklist: c.chipChecklist,
  planned: c.chipPlanned,
  files: c.chipFiles,
};

export const CHIP_HINT: Readonly<Record<CreationChip, string>> = {
  checklist: c.chipChecklistHint,
  planned: c.chipPlannedHint,
  files: c.chipFilesHint,
};

/** Тип стандартного поля окна создания — результат формулы слота (Р12). */
const SLOT_TYPES: Readonly<Record<string, CustomFieldType>> = {
  description: 'long_text',
  deadline: 'datetime',
  assignee: 'user',
  coexecutors: 'user',
  observers: 'user',
  priority: 'enum',
  project: 'project',
};

/** Своё поля окна создания — в тех же настройках, что у блока и формулы:
 *  обязательность, ограничение даты «не раньше сегодня», скрытое значение с редактором, формула. */
export function CreationFieldSettings({
  field,
  definition,
  standardLabel,
  ownDefinitions,
  hostKind,
  readOnly,
  requiredHint,
  excludedProjectTypeIds,
  onFormula,
  onRequired,
  onMinDate,
  onPreset,
}: {
  field: { key: string; extra: CreationExtra };
  definition: CustomFieldDefinition | undefined;
  standardLabel: string;
  ownDefinitions: readonly CustomFieldDefinition[];
  hostKind: 'task' | 'letter';
  readOnly: boolean;
  requiredHint: string;
  /** Типы проектов, исключённые в «Где создаётся» этого типа процесса (#1390). */
  excludedProjectTypeIds?: readonly string[];
  onFormula: (formula: FormulaNode | null) => void;
  onRequired: (required: boolean) => void;
  onMinDate: (minDate: CreationExtra['minDate']) => void;
  onPreset: (preset: CreationExtra['preset']) => void;
}) {
  const key = field.key as CreationFieldKey;
  const hidden = field.extra.preset !== null;
  const canHide = presetAllowed(key);
  const canRequire = requiredAllowed(key);
  const canLimitDate = minDateAllowed(key, ownDefinitions);
  return (
    <>
      <SwitchRow
        title={c.required}
        hint={requiredHint}
        checked={field.extra.required}
        disabled={readOnly || hidden || !canRequire}
        onChange={onRequired}
      />
      {canLimitDate ? (
        <SwitchRow
          title={c.minDateToday}
          hint={c.minDateTodayHint}
          checked={field.extra.minDate === 'today'}
          disabled={readOnly || hidden}
          onChange={(enabled) => onMinDate(enabled ? 'today' : undefined)}
        />
      ) : null}
      <SwitchRow
        title={c.hideTitle}
        hint={canHide ? c.hideHint : c.hideNotAllowed}
        checked={hidden}
        disabled={readOnly || !canHide}
        onChange={(hide) => onPreset(hide ? initialPreset(key) : null)}
      />
      {hidden ? (
        <PanelField label={c.preset}>
          <SlotControl
            slot={{
              key,
              label: null,
              required: field.extra.required,
              preset: field.extra.preset,
            }}
            definition={definition}
            value={field.extra.preset === '' ? undefined : field.extra.preset}
            invalid={false}
            label={c.preset}
            excludedProjectTypeIds={excludedProjectTypeIds}
            onChange={(value) => onPreset((value ?? initialPreset(key)) as CreationExtra['preset'])}
          />
        </PanelField>
      ) : null}
      <PanelField label={ui.formulas.typeFormula.field} hint={ui.formulas.typeFormula.hint}>
        <TypeFormulaControl
          hostKind={hostKind}
          {...(definition
            ? { definition }
            : {
                targetType: SLOT_TYPES[key] ?? 'text',
                targetMultiple: key === 'coexecutors' || key === 'observers',
                label: standardLabel,
              })}
          ownDefinitions={ownDefinitions}
          value={field.extra.formula ?? null}
          readOnly={readOnly}
          allowCurrentUser
          onChange={onFormula}
        />
      </PanelField>
    </>
  );
}

/** Знак чипа — как у настоящего чипа окна создания (`task-create-chips`):
 *  «Чек-лист» — список, «Планируемое время» — таймер. */
const CHIP_ICON: Readonly<Record<CreationChip, LucideIcon>> = {
  checklist: ListChecks,
  planned: Timer,
  files: Paperclip,
};

/** Превью чипа: тот же вид, что у сотрудника внизу окна, — тихая кнопка
 *  `h-8` со СПЛОШНОЙ рамкой (`border-input`) и знаком, а не пунктирный
 *  «пустой» бокс: пунктир читался незаполненным обязательным полем. */
export function ChipPreview({ block }: { block: BuilderBlock<CreationExtra> }) {
  const chip = block.block.replace('chip:', '') as CreationChip;
  const Icon = CHIP_ICON[chip];
  return (
    <div className="flex h-8 min-w-0 items-center gap-1.5 rounded-lg border border-input px-2.5 text-sm text-muted-foreground">
      <Icon className="size-3.5" strokeWidth={1.75} />
      {CHIP_LABEL[chip]}
    </div>
  );
}

/** Системные строки листа: название (с формулой и опцией скрытия #437) и тип —
 *  всегда первые, прокручиваются вместе с полями, как в настоящем окне создания. */
export function CreationFixedRows({
  typeName,
  titleFormula,
  hideTitle = false,
  ownDefinitions,
  hostKind,
  readOnly,
  onChange,
  onHideTitle,
}: {
  typeName: string;
  titleFormula: FormulaNode | null;
  hideTitle?: boolean;
  ownDefinitions: readonly CustomFieldDefinition[];
  hostKind: 'task' | 'letter';
  readOnly: boolean;
  onChange: (formula: FormulaNode | null) => void;
  onHideTitle?: (hidden: boolean) => void;
}) {
  const isLetter = hostKind === 'letter';
  const hidden = !isLetter && hideTitle;
  return (
    <div className="flex min-w-0 flex-col gap-3 px-2" title={b.fixedRow}>
      {/* Единообразный заголовок сверху над полем названия (как у типа, описания и атрибутов). */}
      <div className="flex min-w-0 flex-col gap-1.5">
        <NodeLabel label={isLetter ? ui.letters.fields.subject : ui.taskCreate.titlePlaceholder} />
        <div className="flex min-w-0 items-center gap-1">
          <span
            className={cn(
              'flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-input px-2.5 text-sm text-muted-foreground dark:bg-transparent',
              hidden && 'border-dashed bg-muted/30',
            )}
          >
            <span className="min-w-0 flex-1 truncate">{hidden ? b.titleAutoPlaceholder : ''}</span>
            {hidden ? (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {b.badgeHidden}
              </span>
            ) : null}
            {titleFormula ? (
              <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                {b.badgeFormula}
              </span>
            ) : null}
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground"
                aria-label={b.titleFormula}
                title={b.titleFormula}
              >
                <Settings2 className="size-3.5" strokeWidth={1.75} />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 space-y-3">
              {!isLetter && onHideTitle ? (
                <SwitchRow
                  title={b.hideTitle}
                  hint={b.hideTitleHint}
                  checked={hideTitle}
                  disabled={readOnly}
                  onChange={onHideTitle}
                />
              ) : null}
              <PanelField
                label={b.titleFormula}
                hint={hidden ? b.titleFormulaAutoHint : b.titleFormulaHint}
              >
                <TypeFormulaControl
                  hostKind={hostKind}
                  targetType="text"
                  label={isLetter ? ui.letters.fields.subject : b.systemLabels.title}
                  ownDefinitions={ownDefinitions}
                  value={titleFormula}
                  readOnly={readOnly}
                  allowRelated
                  allowCurrentUser
                  onChange={onChange}
                />
              </PanelField>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <NodeLabel label={isLetter ? ui.letters.fields.type : ui.taskCreate.typeLabel} />
        <span className="relative">
          <PreviewControl kind="select" />
          <span className="absolute inset-y-0 left-2.5 flex items-center truncate text-sm">
            {typeName}
          </span>
        </span>
      </div>
    </div>
  );
}
