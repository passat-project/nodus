import type { ReactNode } from 'react';
import type { CustomFieldDefinition, CustomFieldValue } from '@nodus/contracts';
import { isMultipleCapableType, ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { isListFamily, mergeDraftRefs, type FieldDraft } from '../../lib/field-draft.js';
import { familyModifier, modifierOf } from '../../lib/field-type-families.js';
import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { FieldSettings, SettingRow } from './field-settings.js';

/** Секция формы диалога атрибута с каноническим заголовком `NodeLabel`. */
export function FieldDialogSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <NodeLabel label={label} />
      {children}
    </section>
  );
}

/** Поле формы диалога атрибута с подписью. */
export function FieldDialogLabeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-label text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** Поле значения глобального атрибута компании в диалоге определения. */
export function CompanyValueSection({
  draft,
  definition,
  preview,
  disabled,
  onChange,
}: {
  draft: FieldDraft;
  definition: CustomFieldDefinition | null;
  preview: CustomFieldDefinition | null;
  disabled: boolean;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  if (!draft.isCompany || !preview) return null;
  if (definition === null && isListFamily(draft.family)) {
    // Варианты списка создаются вместе с атрибутом — до сохранения
    // серверных id нет, выбирать не из чего (#646).
    return (
      <p className="text-xs text-muted-foreground">
        {ui.customFields.dialog.companyValueAfterSave}
      </p>
    );
  }
  return (
    <FieldDialogLabeled label={ui.customFields.dialog.companyValue}>
      {/* У существующего атрибута берём настоящее определение (справочник и имена ссылок),
          но подмешиваем актуальный тип и настройки из черновика (`multiple`, `filterTree` — #1748/#1749). */}
      <CustomFieldEditor
        key={`${preview.type}:${draft.modifier ? 'm' : 's'}`}
        definition={
          definition
            ? {
                ...definition,
                type: preview.type,
                settings: {
                  ...definition.settings,
                  ...preview.settings,
                  multiple:
                    isMultipleCapableType(preview.type) && draft.modifier ? true : undefined,
                  filterTree: draft.settings.filterTree ?? null,
                },
              }
            : preview
        }
        value={draft.companyValue ?? undefined}
        refs={draft.companyRefs}
        disabled={disabled}
        variant="form"
        onCommit={(value, picked) =>
          onChange({
            companyValue: value,
            companyRefs: mergeDraftRefs(draft.companyRefs, picked),
          })
        }
      />
    </FieldDialogLabeled>
  );
}

/** Сетка настроек атрибута: модификатор/настройки типа, отчётность и приглашение. */
export function FieldSettingsGrid({
  draft,
  definition,
  disabled,
  onChange,
}: {
  draft: FieldDraft;
  definition: CustomFieldDefinition | null;
  disabled: boolean;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  const family = draft.family;
  if (!family) {
    return <p className="text-sm text-muted-foreground">{ui.customFields.dialog.pickType}</p>;
  }
  const savedModifier = definition !== null && modifierOf(definition.type) !== null;
  const savedMultiple = definition !== null && definition.settings.multiple === true;
  const hasSettings =
    familyModifier(family) !== null ||
    family === 'number' ||
    family === 'money' ||
    family === 'registry_row';

  return (
    <div className={cn('grid gap-5', !draft.isCompany && family !== 'counter' && 'grid-cols-2')}>
      {hasSettings ? (
        <FieldDialogSection label={ui.customFields.dialog.settings}>
          <FieldSettings
            family={family}
            settings={draft.settings}
            modifier={draft.modifier}
            modifierLocked={savedModifier}
            savedMultiple={savedMultiple}
            registryLocked={definition !== null}
            disabled={disabled}
            onSettingsChange={(settings) => onChange({ settings })}
            onModifierChange={(modifier) => {
              // Адаптируем значение глобальной переменной при переключении `multiple` (`x ↔ [x]`, #1748).
              let nextCompany: Partial<FieldDraft> = {};
              if (draft.isCompany && family !== 'text') {
                const raw = draft.companyValue;
                if (modifier && typeof raw === 'string') {
                  nextCompany = { companyValue: [raw] as CustomFieldValue };
                } else if (!modifier && Array.isArray(raw)) {
                  nextCompany =
                    raw.length === 1
                      ? { companyValue: raw[0] as CustomFieldValue }
                      : { companyValue: null, companyRefs: [] };
                }
              }
              onChange({
                modifier,
                ...nextCompany,
                // При смене одиночного/множественного режима сбрасываем статическое умолчание,
                // чтобы форма умолчания не держала несовместимый тип значения (#1748).
                ...(family !== 'text' && draft.defaultMode === 'static'
                  ? { defaultValue: null, defaultRefs: [] }
                  : {}),
              });
            }}
          />
        </FieldDialogSection>
      ) : null}
      {!draft.isCompany && family !== 'counter' ? (
        <FieldDialogSection label={ui.customFields.dialog.visibility}>
          <SettingRow
            label={ui.customFields.dialog.reportIndexed}
            hint={ui.customFields.dialog.reportIndexedHint}
          >
            <Switch
              checked={draft.reportIndexed}
              disabled={disabled}
              aria-label={ui.customFields.dialog.reportIndexed}
              onCheckedChange={(reportIndexed) => onChange({ reportIndexed })}
            />
          </SettingRow>
        </FieldDialogSection>
      ) : null}
      {draft.bindings.employeeCard && !draft.isCompany ? (
        <FieldDialogSection label={ui.customFields.dialog.inviteSection}>
          <SettingRow label={ui.customFields.dialog.requiredOnInvite}>
            <Switch
              checked={draft.requiredOnInvite}
              disabled={disabled}
              aria-label={ui.customFields.dialog.requiredOnInvite}
              onCheckedChange={(requiredOnInvite) => onChange({ requiredOnInvite })}
            />
          </SettingRow>
        </FieldDialogSection>
      ) : null}
    </div>
  );
}
