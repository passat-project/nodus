import { ui } from '@nodus/contracts';
import { NodeLabel } from '@nodus/ui/components/node-label';

import type { DraftIssue, FieldDraft } from '../../lib/field-draft.js';
import { FieldOptionsEditor } from './field-options-editor.js';

/** Секция настройки вариантов списка в диалоге атрибута (вынесена по лимиту I5). */
export function FieldOptionsSection({
  draft,
  multiple,
  shared,
  disabled,
  optionsReadOnly,
  errors,
  issues,
  removedOptions,
  onChange,
}: {
  draft: FieldDraft;
  multiple: boolean;
  shared: boolean;
  disabled: boolean;
  optionsReadOnly: boolean;
  errors: { options?: string };
  issues: readonly DraftIssue[];
  removedOptions: number;
  onChange: (next: Partial<FieldDraft>) => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <NodeLabel label={ui.customFields.dialog.options} />
        <span className="text-label-sm text-muted-foreground">
          {ui.customFields.dialog.optionDefault}
        </span>
      </div>
      {shared ? (
        <p className="text-xs text-muted-foreground">{ui.customFields.dialog.optionsShared}</p>
      ) : null}
      {optionsReadOnly ? (
        <p className="text-xs text-muted-foreground">{ui.customFields.dialog.dictionaryReadOnly}</p>
      ) : null}
      <FieldOptionsEditor
        options={draft.options}
        defaultIds={draft.defaultOptionIds}
        multiple={multiple}
        disabled={disabled}
        optionsReadOnly={optionsReadOnly}
        onChange={(options) => onChange({ options })}
        onDefaultChange={(defaultOptionIds) => onChange({ defaultOptionIds })}
      />
      {errors.options ? <p className="text-xs text-danger">{errors.options}</p> : null}
      {removedOptions > 0 ? (
        <p className="text-xs text-muted-foreground">{ui.customFields.dialog.optionsDeleteHint}</p>
      ) : null}
      {issues.includes('optionsDuplicate') ? (
        <p className="text-xs text-danger">{ui.customFields.dialog.optionsDuplicate}</p>
      ) : draft.options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{ui.customFields.dialog.optionsEmpty}</p>
      ) : null}
    </section>
  );
}
