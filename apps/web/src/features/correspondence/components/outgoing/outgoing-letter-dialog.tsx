import { useMemo, useRef, useState } from 'react';
import { FileText, Loader2, Lock, Paperclip, Reply, Upload, X } from 'lucide-react';
import type {
  ContactRef,
  CounterpartyRef,
  CustomFieldValues,
  LetterDetail,
} from '@nodus/contracts';
import {
  bindingsOf,
  creationSlots,
  customFieldIdOfKey,
  effectiveCreationForm,
  isCreationValueFilled,
  slotLabel,
  ui,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Switch } from '@nodus/ui/components/switch';

import { apiUpload } from '../../../../shared/api-client.js';
import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { CounterpartyCombobox } from '../../../../shared/counterparties/counterparty-combobox.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { CustomFieldEditor } from '../../../../shared/custom-fields/value-editor.js';
import { formatBytes } from '../../../../shared/lib/format.js';
import { ProjectPicker } from '../../../../shared/ui/project-picker.js';
import { useCreateOutgoingLetter } from '../../api/letters-outgoing-mutations.js';
import { useLetterTypes } from '../../api/letters-queries.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { SignerField } from '../registration/signer-field.js';

const t = ui.letters.outgoing;

/** Собирает тему ответа по входящему: «На № … от … . <тема>». */
function replySubjectOf(replyTo: LetterDetail): string {
  const num = replyTo.theirNumber?.trim() || replyTo.regNumber?.trim() || '';
  const dt = replyTo.theirDate
    ? formatIsoDate(replyTo.theirDate)
    : replyTo.regDate
      ? formatIsoDate(replyTo.regDate)
      : '';
  const prefix = num && dt ? `На № ${num} от ${dt}` : num ? `На № ${num}` : '';
  const base = replyTo.subject?.trim() ?? '';
  return prefix && base ? `${prefix}. ${base}` : prefix || base;
}

/**
 * Диалог создания исходящего письма или ответа на входящее (#464):
 * - рисуется по опубликованной `creation`-форме выбранного типа исходящего;
 * - при `replyTo` предзаполняет корреспондента, адресата, проект, тему и
 *   фиксирует конфиденциальность, если входящее конфиденциальное;
 * - поддерживает прикрепление основного документа и приложений сразу в окне
 *   (догружаются после создания черновика).
 */
export function OutgoingLetterDialog({
  open,
  onOpenChange,
  replyTo,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Входящее письмо, на которое создаётся ответ (режим «Ответить»). */
  replyTo?: LetterDetail;
  onCreated: (letter: LetterDetail) => void;
}) {
  const { data: allTypes = [] } = useLetterTypes();
  const outgoingTypes = useMemo(
    () => allTypes.filter((item) => item.direction === 'outgoing' && item.viewer.canCreate),
    [allTypes],
  );
  const defaultType =
    outgoingTypes.find((item) => item.code === 'letter-outgoing') ?? outgoingTypes[0];

  const [typeId, setTypeId] = useState<string>('');
  const activeType = outgoingTypes.find((item) => item.id === typeId) ?? defaultType;

  const [subject, setSubject] = useState(() => (replyTo ? replySubjectOf(replyTo) : ''));
  const [counterparty, setCounterparty] = useState<CounterpartyRef | null>(
    () => replyTo?.counterparty ?? null,
  );
  const [signer, setSigner] = useState<ContactRef | null>(() => replyTo?.signer ?? null);
  const [projectId, setProjectId] = useState<string | null>(() => replyTo?.project?.id ?? null);
  const [confidential, setConfidential] = useState(() => Boolean(replyTo?.confidential));
  const [customFields, setCustomFields] = useState<CustomFieldValues>({});
  const [mainFile, setMainFile] = useState<File | null>(null);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  const mainInputRef = useRef<HTMLInputElement>(null);
  const attInputRef = useRef<HTMLInputElement>(null);
  const createOutgoing = useCreateOutgoingLetter();
  const { data: definitions = [] } = useCustomFieldDefinitions('letter');

  const form = useMemo(
    () => effectiveCreationForm(activeType?.creationForm, 'letter'),
    [activeType?.creationForm],
  );
  const visibleSlots = useMemo(
    () => creationSlots(form).filter((slot) => slot.preset === null),
    [form],
  );
  const typeDefinitions = useMemo(
    () =>
      activeType
        ? definitions.filter((d) => bindingsOf(d).processTypeIds.includes(activeType.id))
        : [],
    [activeType, definitions],
  );

  const canSubmit = useMemo(() => {
    if (!subject.trim()) return false;
    for (const slot of visibleSlots) {
      if (!slot.required) continue;
      if (slot.key === 'mainDocument' || slot.key === 'attachments') continue;
      const cfId = customFieldIdOfKey(slot.key);
      const val =
        slot.key === 'counterparty'
          ? counterparty?.id
          : slot.key === 'signer'
            ? signer?.id
            : slot.key === 'project'
              ? projectId
              : slot.key === 'replyTo'
                ? replyTo?.id
                : cfId
                  ? customFields[cfId]
                  : true;
      if (!isCreationValueFilled(slot.key, val)) return false;
    }
    return true;
  }, [counterparty?.id, customFields, projectId, replyTo?.id, signer?.id, subject, visibleSlots]);

  const submitting = createOutgoing.isPending || uploadingFiles;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || submitting) return;
    try {
      let created = await createOutgoing.mutateAsync({
        ...(activeType ? { typeId: activeType.id } : {}),
        subject: subject.trim(),
        counterpartyId: counterparty?.id ?? null,
        signerId: signer?.id ?? null,
        projectId,
        ...(replyTo ? { replyToLetterId: replyTo.id } : {}),
        confidential: replyTo?.confidential ? true : confidential,
        ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
      });
      if (mainFile || attachments.length > 0) {
        setUploadingFiles(true);
        if (mainFile) {
          const fd = new FormData();
          fd.append('role', 'main');
          fd.append('files', mainFile, mainFile.name);
          created = await apiUpload<LetterDetail>(`/letters/${created.id}/attachments`, fd, {
            mswBypassIfLive: 'letters',
          });
        }
        if (attachments.length > 0) {
          const fd = new FormData();
          fd.append('role', 'attachment');
          for (const file of attachments) fd.append('files', file, file.name);
          created = await apiUpload<LetterDetail>(`/letters/${created.id}/attachments`, fd, {
            mswBypassIfLive: 'letters',
          });
        }
      }
      onOpenChange(false);
      onCreated(created);
    } finally {
      setUploadingFiles(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-[560px] flex-col gap-4 overflow-hidden rounded-[14px] p-5 sm:max-w-[560px]">
        <DialogHeader className="shrink-0">
          <DialogTitle>{replyTo ? t.replyTitle : t.createTitle}</DialogTitle>
          <DialogDescription>
            {replyTo
              ? `${t.replyToLabel}: ${replyTo.regNumber ?? replyTo.subject ?? ''}`
              : t.subjectPlaceholder}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
            {replyTo ? (
              <div className="flex items-center gap-2 rounded-[10px] border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <Reply className="size-3.5 shrink-0 text-primary" />
                <span className="truncate font-medium text-foreground">
                  {replyTo.regNumber ?? ui.letters.noSubject}
                </span>
                {replyTo.subject ? <span className="truncate">— {replyTo.subject}</span> : null}
              </div>
            ) : null}

            {outgoingTypes.length > 1 ? (
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-muted-foreground">
                  {ui.letters.fields.type}
                </label>
                <Select
                  value={activeType?.id ?? ''}
                  disabled={submitting}
                  onValueChange={setTypeId}
                >
                  <SelectTrigger className="h-8 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {outgoingTypes.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                {ui.letters.fields.subject}
                <span className="ml-0.5 text-primary">*</span>
              </label>
              <Input
                autoFocus
                value={subject}
                disabled={submitting}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.subjectPlaceholder}
                className="h-8 text-sm"
              />
            </div>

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
                      onChange={(ref) => {
                        setCounterparty(ref);
                        if (ref?.id !== counterparty?.id) setSigner(null);
                      }}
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
                      onChange={setSigner}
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
                      onChange={(next) => setProjectId(next ?? null)}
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
                        setMainFile(e.target.files?.[0] ?? null);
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
                        <button type="button" onClick={() => setMainFile(null)}>
                          <X className="size-3.5 text-muted-foreground hover:text-foreground" />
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
                        if (list.length > 0) setAttachments((prev) => [...prev, ...list]);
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
                              onClick={() =>
                                setAttachments((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <X className="size-3.5 text-muted-foreground hover:text-foreground" />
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
                const lockedConfidential = Boolean(replyTo?.confidential);
                return (
                  <div key={slot.key} className="flex items-center justify-between gap-3 pt-1">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <Lock className="size-3.5" />
                      {label}
                    </span>
                    <Switch
                      checked={lockedConfidential ? true : confidential}
                      disabled={submitting || lockedConfidential}
                      onCheckedChange={setConfidential}
                    />
                  </div>
                );
              }
              return null;
            })}

            {typeDefinitions.length > 0 ? (
              <div className="mt-1 flex flex-col gap-2">
                {typeDefinitions.map((definition) => (
                  <div key={definition.id} className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      {definition.name}
                    </span>
                    <CustomFieldEditor
                      definition={definition}
                      value={customFields[definition.id]}
                      refs={[]}
                      variant="form"
                      onCommit={(next) => {
                        setCustomFields((prev) => {
                          const updated = { ...prev };
                          if (next === null) delete updated[definition.id];
                          else updated[definition.id] = next;
                          return updated;
                        });
                      }}
                    />
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <DialogFooter className="shrink-0">
            <Button
              type="button"
              variant="ghost"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={!canSubmit || submitting}>
              {submitting ? (
                <Loader2 className="size-4 animate-spin" data-icon="inline-start" />
              ) : null}
              {ui.common.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
