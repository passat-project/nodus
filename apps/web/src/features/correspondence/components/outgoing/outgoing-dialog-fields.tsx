import { useRef } from 'react';
import { FileText, Lock, Paperclip, Upload, X } from 'lucide-react';
import type {
  ContactRef,
  CounterpartyRef,
  CustomFieldDefinition,
  CustomFieldValue,
  CustomFieldValues,
} from '@nodus/contracts';
import { creationSlots, customFieldIdOfKey, slotLabel, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';

import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { CounterpartyCombobox } from '../../../../shared/counterparties/counterparty-combobox.js';
import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { formatBytes } from '../../../../shared/lib/format.js';
import { ProjectPicker } from '../../../../shared/ui/project-picker.js';
import { SignerField } from '../registration/signer-field.js';
import { OutgoingReplyToField, type ReplyToSelection } from './outgoing-reply-to-field.js';

const t = ui.letters.outgoing;

/**
 * Рендер слотов опубликованной формы создания исходящего письма (#464):
 * показываются строго те системные поля и атрибуты, которые настроены
 * в «Форме создания» типа письма в Автоматизации (без скрытых авто-добавок).
 */
export function OutgoingDialogFields({
  visibleSlots,
  typeDefinitions,
  defsById,
  counterparty,
  onCounterpartyChange,
  signer,
  onSignerChange,
  projectId,
  onProjectChange,
  replyTo,
  replyToLocked,
  onReplyToChange,
  mainFile,
  onMainFileChange,
  attachments,
  onAttachmentsChange,
  confidential,
  lockedConfidential,
  onConfidentialChange,
  customFields,
  onCustomFieldChange,
  submitting,
}: {
  visibleSlots: readonly ReturnType<typeof creationSlots>[number][];
  typeDefinitions: readonly CustomFieldDefinition[];
  defsById: ReadonlyMap<string, CustomFieldDefinition>;
  counterparty: CounterpartyRef | null;
  onCounterpartyChange: (next: CounterpartyRef | null) => void;
  signer: ContactRef | null;
  onSignerChange: (next: ContactRef | null) => void;
  projectId: string | null;
  onProjectChange: (next: string | null) => void;
  replyTo: ReplyToSelection | null;
  replyToLocked: boolean;
  onReplyToChange: (next: ReplyToSelection | null) => void;
  mainFile: File | null;
  onMainFileChange: (next: File | null) => void;
  attachments: readonly File[];
  onAttachmentsChange: (updater: (prev: File[]) => File[]) => void;
  confidential: boolean;
  lockedConfidential: boolean;
  onConfidentialChange: (next: boolean) => void;
  customFields: CustomFieldValues;
  onCustomFieldChange: (fieldId: string, next: CustomFieldValue | null) => void;
  submitting: boolean;
}) {
  const mainInputRef = useRef<HTMLInputElement>(null);
  const attInputRef = useRef<HTMLInputElement>(null);

  return (
    <>
      {visibleSlots.map((slot) => {
        const label = slotLabel(slot, { definitions: typeDefinitions });
        const reqMark = slot.required ? <span className="ml-0.5 text-primary">*</span> : null;
        if (slot.key === 'counterparty') {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {label}
                {reqMark}
              </span>
              <CounterpartyCombobox
                ariaLabel={label}
                value={counterparty}
                onChange={onCounterpartyChange}
              />
            </div>
          );
        }
        if (slot.key === 'signer') {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {label}
                {reqMark}
              </span>
              <SignerField
                counterpartyId={counterparty?.id ?? null}
                value={signer}
                onChange={onSignerChange}
              />
            </div>
          );
        }
        if (slot.key === 'project' && projectsAvailable('letters')) {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {label}
                {reqMark}
              </span>
              <ProjectPicker
                ariaLabel={label}
                value={projectId ?? undefined}
                onChange={(next) => onProjectChange(next ?? null)}
              />
            </div>
          );
        }
        if (slot.key === 'replyTo') {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {label}
                {reqMark}
              </span>
              <OutgoingReplyToField
                value={replyTo}
                counterparty={counterparty}
                projectId={projectId}
                locked={replyToLocked}
                disabled={submitting}
                onChange={onReplyToChange}
                onPickMeta={(picked) => {
                  if (!counterparty && picked.counterparty) {
                    onCounterpartyChange(picked.counterparty);
                  }
                  if (!projectId && picked.projectId) {
                    onProjectChange(picked.projectId);
                  }
                }}
              />
            </div>
          );
        }
        if (slot.key === 'mainDocument') {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{label}</span>
              <input
                ref={mainInputRef}
                type="file"
                className="hidden"
                onChange={(e) => {
                  onMainFileChange(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
              {mainFile ? (
                <div className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm">
                  <FileText className="size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1 truncate">{mainFile.name}</span>
                  <span className="font-mono text-xs text-muted-foreground tabular-nums">
                    {formatBytes(mainFile.size)}
                  </span>
                  <button
                    type="button"
                    data-compact-btn=""
                    aria-label={ui.common.remove}
                    onClick={() => onMainFileChange(null)}
                    className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting}
                  onClick={() => mainInputRef.current?.click()}
                  className="w-fit"
                >
                  <Upload className="size-3.5" data-icon="inline-start" />
                  {t.uploadDocument}
                </Button>
              )}
            </div>
          );
        }
        if (slot.key === 'attachments') {
          return (
            <div key={slot.key} className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">{label}</span>
              <input
                ref={attInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  if (list.length > 0) onAttachmentsChange((prev) => [...prev, ...list]);
                  e.target.value = '';
                }}
              />
              {attachments.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {attachments.map((file, idx) => (
                    <div
                      key={`${file.name}-${idx}`}
                      className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1 text-xs"
                    >
                      <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                      <button
                        type="button"
                        data-compact-btn=""
                        aria-label={ui.common.remove}
                        onClick={() =>
                          onAttachmentsChange((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:text-foreground"
                      >
                        <X className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={submitting}
                onClick={() => attInputRef.current?.click()}
                className="w-fit"
              >
                <Paperclip className="size-3.5" data-icon="inline-start" />
                {t.addAttachment}
              </Button>
            </div>
          );
        }
        if (slot.key === 'confidential') {
          return (
            <div key={slot.key} className="flex items-center justify-between gap-3 pt-1">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Lock className="size-3.5" />
                {label}
              </span>
              <Switch
                checked={lockedConfidential ? true : confidential}
                disabled={submitting || lockedConfidential}
                onCheckedChange={onConfidentialChange}
              />
            </div>
          );
        }
        const cfId = customFieldIdOfKey(slot.key);
        const def = cfId ? defsById.get(cfId) : undefined;
        if (def) {
          return (
            <div key={slot.key} className="flex min-w-0 flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                {label}
                {reqMark}
              </span>
              <CustomFieldEditor
                definition={def}
                value={customFields[def.id]}
                refs={[]}
                variant="form"
                onCommit={(next) => onCustomFieldChange(def.id, next)}
              />
            </div>
          );
        }
        return null;
      })}
    </>
  );
}
