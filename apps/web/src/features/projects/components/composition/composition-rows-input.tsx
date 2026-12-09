import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { CustomFieldDefinition, CustomFieldValues } from '@nodus/contracts';
import { isCustomFieldValueFilled, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { cn } from '@nodus/ui/lib/utils';

import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import type { CompositionRowEntry } from './composition-model.js';

const c = ui.projectScheme.forms.composition;

/**
 * Компактный однострочный ввод списка названий (например, «Стадия» или «Здание»):
 * чипы уже добавленных значений + инпут прямо внутри рамки (Enter или потеря фокуса
 * добавляет значение, Backspace удаляет последнее — без прыжков окна и лишних кнопок).
 */
export function CompactRowsTagInput({
  label,
  contextNote,
  hint,
  rows,
  disabled,
  onChange,
}: {
  label: string;
  contextNote?: string | null;
  hint?: string | null;
  rows: readonly CompositionRowEntry[];
  disabled: boolean;
  onChange: (next: CompositionRowEntry[]) => void;
}) {
  const [draft, setDraft] = useState('');

  const commitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onChange([...rows, { id: `r_${Date.now()}_${rows.length}`, name: trimmed, customFields: {} }]);
    setDraft('');
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-1.5">
        <NodeLabel label={label} />
        {contextNote ? (
          <span className="text-xs font-normal text-muted-foreground">{contextNote}</span>
        ) : null}
      </div>
      <div className="flex min-h-8 flex-wrap items-center gap-1 rounded-lg border border-input px-2 py-1 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/30">
        {rows.map((row) => (
          <span
            key={row.id}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-muted px-2 text-xs font-medium text-foreground"
          >
            <span className="max-w-36 truncate" title={row.name}>
              {row.name}
            </span>
            {!disabled ? (
              <button
                type="button"
                aria-label={`${c.previewRemoveFolder}: ${row.name}`}
                onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3" strokeWidth={2} />
              </button>
            ) : null}
          </span>
        ))}
        <input
          type="text"
          value={draft}
          disabled={disabled}
          aria-label={label}
          placeholder={rows.length === 0 ? c.rowNamePlaceholder : ''}
          className="h-6 min-w-24 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            } else if (e.key === 'Backspace' && draft === '' && rows.length > 0) {
              onChange(rows.slice(0, -1));
            }
          }}
        />
        {draft.trim().length > 0 && !disabled ? (
          <button
            type="button"
            aria-label={c.addRow}
            onMouseDown={(e) => e.preventDefault()}
            onClick={commitDraft}
            className="inline-flex size-5 shrink-0 items-center justify-center rounded text-primary hover:bg-primary/10"
          >
            <Plus className="size-3.5" strokeWidth={2} />
          </button>
        ) : null}
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** Расширенный ввод строк `rows`, когда у вида папки есть обязательные пользовательские атрибуты. */
export function DetailedRowsInput({
  label,
  contextNote,
  hint,
  rows,
  requiredDefs,
  disabled,
  onChange,
}: {
  label: string;
  contextNote?: string | null;
  hint?: string | null;
  rows: readonly CompositionRowEntry[];
  requiredDefs: readonly CustomFieldDefinition[];
  disabled: boolean;
  onChange: (next: CompositionRowEntry[]) => void;
}) {
  const addRow = () =>
    onChange([...rows, { id: `r_${Date.now()}_${rows.length}`, name: '', customFields: {} }]);
  const patchRow = (rowId: string, patch: Partial<CompositionRowEntry>) =>
    onChange(rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)));
  const patchRowField = (rowId: string, fieldId: string, val: CustomFieldValues[string] | null) =>
    onChange(
      rows.map((r) => {
        if (r.id !== rowId) return r;
        const next = { ...r.customFields };
        if (val === null) delete next[fieldId];
        else next[fieldId] = val;
        return { ...r, customFields: next };
      }),
    );

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-1.5">
          <NodeLabel label={label} />
          {contextNote ? (
            <span className="text-xs font-normal text-muted-foreground">{contextNote}</span>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={disabled}
          onClick={addRow}
        >
          <Plus data-icon="inline-start" className="size-3.5" strokeWidth={1.75} />
          {c.addRow}
        </Button>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="flex flex-wrap items-end gap-2">
          <Input
            value={row.name}
            disabled={disabled}
            placeholder={c.rowNamePlaceholder}
            className="h-8 min-w-40 flex-1"
            onChange={(e) => patchRow(row.id, { name: e.target.value })}
          />
          {requiredDefs.map((def) => {
            const val = row.customFields[def.id];
            const empty = !isCustomFieldValueFilled(val);
            return (
              <div key={def.id} className="flex min-w-36 flex-1 flex-col gap-0.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {def.name}
                  <span className="ml-0.5 text-danger">*</span>
                </span>
                <div className={cn('rounded-md', empty && 'ring-1 ring-danger/70')}>
                  <CustomFieldEditor
                    definition={def}
                    value={val}
                    refs={[]}
                    variant="form"
                    disabled={disabled}
                    onCommit={(nextVal) => patchRowField(row.id, def.id, nextVal)}
                  />
                </div>
              </div>
            );
          })}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="shrink-0 text-muted-foreground hover:text-danger"
            disabled={disabled}
            aria-label={c.previewRemoveFolder}
            onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
          >
            <Trash2 className="size-3.5" strokeWidth={1.75} />
          </Button>
        </div>
      ))}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
