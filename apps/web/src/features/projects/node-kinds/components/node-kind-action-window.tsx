import {
  customFieldKey,
  ui,
  type CustomFieldDefinition,
  type FolderActionDef,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';

/** Секция «Окно» центрального диалога настройки действия папки (#865). */
export function NodeKindActionWindowSection({
  actionName,
  form,
  nodeFields,
  canSetup,
  onChange,
}: {
  actionName: string;
  form: FolderActionDef['form'];
  nodeFields: readonly CustomFieldDefinition[];
  canSetup: boolean;
  onChange: (patch: Partial<FolderActionDef['form']>) => void;
}) {
  const s = ui.nodeKinds.actions;
  return (
    <>
      <SwitchRow
        title={s.windowEnabled}
        checked={form.enabled}
        disabled={!canSetup}
        onChange={(enabled) => onChange({ enabled })}
      />
      {form.enabled ? (
        <>
          <div className="grid grid-cols-2 gap-4">
            <PanelField label={s.windowTitle}>
              <Input
                value={form.title ?? ''}
                disabled={!canSetup}
                maxLength={80}
                placeholder={actionName || s.namePlaceholder}
                onChange={(e) => onChange({ title: e.target.value || undefined })}
                className="h-8 text-sm"
              />
            </PanelField>
            <PanelField label={s.windowSubmit}>
              <Input
                value={form.submitLabel ?? ''}
                disabled={!canSetup}
                maxLength={40}
                placeholder={actionName || s.save}
                onChange={(e) => onChange({ submitLabel: e.target.value || undefined })}
                className="h-8 text-sm"
              />
            </PanelField>
          </div>
          <PanelField label={s.windowComment}>
            <Select
              value={form.comment}
              disabled={!canSetup}
              onValueChange={(comment) =>
                onChange({ comment: comment as FolderActionDef['form']['comment'] })
              }
            >
              <SelectTrigger className="h-8 w-full text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="hidden">{s.commentHidden}</SelectItem>
                <SelectItem value="optional">{s.commentOptional}</SelectItem>
                <SelectItem value="required">{s.commentRequired}</SelectItem>
              </SelectContent>
            </Select>
          </PanelField>
          {nodeFields.length > 0 ? (
            <PanelField label={s.windowFields}>
              <div className="flex flex-wrap gap-1.5">
                {nodeFields.map((f) => {
                  const key = customFieldKey(f.id);
                  const entry = form.fields.find((item) => item.field === key);
                  return (
                    <span key={f.id} className="inline-flex items-center">
                      <button
                        type="button"
                        disabled={!canSetup}
                        onClick={() =>
                          onChange({
                            fields: entry
                              ? form.fields.filter((item) => item.field !== key)
                              : [...form.fields, { field: key, required: false }],
                          })
                        }
                        className={cn(
                          'inline-flex h-7 items-center border px-2.5 pt-px text-xs leading-none transition-colors',
                          entry
                            ? 'rounded-l-md border-primary bg-primary/10 text-primary'
                            : 'rounded-md border-border bg-transparent text-muted-foreground hover:bg-accent',
                        )}
                      >
                        {f.name}
                      </button>
                      {entry ? (
                        <button
                          type="button"
                          disabled={!canSetup}
                          title={s.requiredMark}
                          aria-label={`${f.name}: ${s.requiredMark}`}
                          aria-pressed={entry.required}
                          onClick={() =>
                            onChange({
                              fields: form.fields.map((item) =>
                                item.field === key ? { ...item, required: !item.required } : item,
                              ),
                            })
                          }
                          className={cn(
                            'inline-flex h-7 items-center rounded-r-md border border-l-0 px-2 pt-px text-xs leading-none transition-colors',
                            entry.required
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-primary bg-transparent text-muted-foreground hover:bg-accent',
                          )}
                        >
                          *
                        </button>
                      ) : null}
                    </span>
                  );
                })}
              </div>
            </PanelField>
          ) : null}
        </>
      ) : null}
    </>
  );
}
