import type { CustomFieldDefinition } from '@nodus/contracts';
import { isFilterableRefType, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { Textarea } from '@nodus/ui/components/textarea';

import {
  draftDefinition,
  draftType,
  isListFamily,
  pruneBindingFormulas,
  type DraftIssue,
  type FieldDraft,
} from '../../lib/field-draft.js';
import { CounterPanel } from './counter-panel.js';
import { FieldDefaultValue } from './field-default-value.js';
import { FieldOptionsSection } from './field-dialog-options-section.js';
import {
  CompanyValueSection,
  FieldDialogLabeled,
  FieldDialogSection,
  FieldSettingsGrid,
} from './field-dialog-sections.js';
import { FieldFilterSection } from './field-filter-section.js';
import { FieldKindOptions } from './field-kind-picker.js';
import { FieldUsagePicker } from './field-usage-picker.js';

/** Основная форма создания и редактирования определения атрибута. */
export function FieldDialogForm({
  draft,
  definition,
  shared,
  disabled,
  optionsReadOnly,
  errors,
  issues,
  currencyFallback,
  removedOptions,
  suggestion,
  onOpenSuggestion,
  onChange,
}: {
  draft: FieldDraft | null;
  definition: CustomFieldDefinition | null;
  shared: boolean;
  disabled: boolean;
  /** Без `dictionary.manage` варианты списка — только чтение (#491). */
  optionsReadOnly: boolean;
  errors: { name?: string; options?: string };
  issues: readonly DraftIssue[];
  currencyFallback: string | null;
  /** Сколько сохранённых вариантов удалено в черновике (честное предупреждение). */
  removedOptions: number;
  /** Дубль имени: существующий атрибут, предлагаемый к открытию (В3). */
  suggestion: { definitionId: string; name: string } | null;
  onOpenSuggestion: (definitionId: string) => void;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  if (draft === null) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-8 w-2/3" />
      </div>
    );
  }

  const family = draft.family;
  const type = draftType(draft);
  const list = isListFamily(family);
  const preview = draftDefinition(draft, currencyFallback);
  // Вид использования фиксируется при создании: PATCH не меняет isCompany (#646).
  const kindLocked = definition !== null;

  return (
    <div className="flex flex-col gap-5 pb-1">
      <FieldDialogSection label={ui.customFields.dialog.main}>
        <FieldDialogLabeled label={ui.customFields.dialog.name}>
          <Input
            autoFocus={definition === null}
            value={draft.name}
            maxLength={60}
            disabled={disabled}
            placeholder={ui.customFields.dialog.namePlaceholder}
            aria-invalid={errors.name !== undefined || undefined}
            onChange={(e) => onChange({ name: e.target.value })}
            className="h-8 text-sm"
          />
          {errors.name ? <span className="text-xs text-danger">{errors.name}</span> : null}
          {suggestion ? (
            <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
              {ui.customFields.dialog.nameTaken}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onOpenSuggestion(suggestion.definitionId)}
                className="font-medium text-info underline-offset-2 hover:underline"
              >
                {ui.customFields.dialog.openExisting}
              </button>
            </span>
          ) : null}
        </FieldDialogLabeled>
        <FieldDialogLabeled label={ui.customFields.dialog.hint}>
          <Textarea
            value={draft.hint}
            maxLength={300}
            disabled={disabled}
            rows={2}
            placeholder={ui.customFields.dialog.hintPlaceholder}
            onChange={(e) => onChange({ hint: e.target.value })}
            className="resize-none text-sm"
          />
        </FieldDialogLabeled>
      </FieldDialogSection>

      <FieldDialogSection label={ui.customFields.dialog.kind}>
        <FieldKindOptions
          draft={draft}
          family={family}
          disabled={disabled}
          kindLocked={kindLocked}
          onChange={onChange}
        />
        <CompanyValueSection
          draft={draft}
          definition={definition}
          preview={preview}
          disabled={disabled}
          onChange={onChange}
        />
      </FieldDialogSection>

      {family === 'counter' && !draft.isCompany ? (
        <CounterPanel
          draft={draft}
          definition={definition}
          preview={preview}
          disabled={disabled}
          onChange={onChange}
        />
      ) : null}

      {!draft.isCompany && family !== 'counter' ? (
        <FieldDialogSection label={ui.customFields.bind.field}>
          <FieldUsagePicker
            definition={preview}
            bindings={draft.bindings}
            bindingFormulas={draft.bindingFormulas}
            onBindingFormulasChange={(bindingFormulas) => onChange({ bindingFormulas })}
            disabled={disabled}
            onChange={(bindings) =>
              onChange({
                bindings,
                bindingFormulas: pruneBindingFormulas(draft.bindingFormulas, bindings),
                // #815: флаг имеет смысл только с «Карточкой сотрудника».
                ...(bindings.employeeCard ? {} : { requiredOnInvite: false }),
              })
            }
          />
        </FieldDialogSection>
      ) : null}

      <FieldSettingsGrid
        draft={draft}
        definition={definition}
        disabled={disabled}
        onChange={onChange}
      />

      {type && isFilterableRefType(type) ? (
        <FieldFilterSection
          fieldType={type}
          registryId={draft.settings.registryId}
          value={draft.settings.filterTree}
          disabled={disabled}
          onChange={(filterTree) => onChange({ settings: { ...draft.settings, filterTree } })}
        />
      ) : null}

      {list ? (
        <FieldOptionsSection
          draft={draft}
          multiple={draft.modifier}
          shared={shared}
          disabled={disabled}
          optionsReadOnly={optionsReadOnly}
          errors={errors}
          issues={issues}
          removedOptions={removedOptions}
          onChange={onChange}
        />
      ) : null}

      {family && !list && family !== 'counter' && !draft.isCompany && preview ? (
        <FieldDialogSection label={ui.customFields.dialog.defaultValue}>
          <FieldDefaultValue
            // Ремоунт при смене типа или множественности: редактор прежнего режима
            // не держит чужое значение.
            key={`${type ?? ''}:${draft.modifier ? 'm' : 's'}`}
            definition={preview}
            value={draft.defaultValue}
            refs={draft.defaultRefs}
            mode={draft.defaultMode}
            disabled={disabled}
            onModeChange={(defaultMode) => onChange({ defaultMode })}
            onChange={(defaultValue, defaultRefs) => onChange({ defaultValue, defaultRefs })}
          />
        </FieldDialogSection>
      ) : null}
    </div>
  );
}
