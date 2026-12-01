import { useMemo, useState } from 'react';
import { Loader2, Reply } from 'lucide-react';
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

import { apiUpload } from '../../../../shared/api-client.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { useCreateOutgoingLetter } from '../../api/letters-outgoing-mutations.js';
import { useLetterTypes } from '../../api/letters-queries.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { OutgoingDialogFields } from './outgoing-dialog-fields.js';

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
  const defsById = useMemo(() => new Map(typeDefinitions.map((d) => [d.id, d])), [typeDefinitions]);
  // Атрибуты, которые уже явно размещены в форме создания (или зафиксированы пресетом),
  // не дублируем в нижнем блоке.
  const formCustomFieldIds = useMemo(() => {
    const ids = new Set<string>();
    for (const slot of creationSlots(form)) {
      const cfId = customFieldIdOfKey(slot.key);
      if (cfId) ids.add(cfId);
    }
    return ids;
  }, [form]);
  const extraDefinitions = useMemo(
    () => typeDefinitions.filter((d) => !formCustomFieldIds.has(d.id)),
    [formCustomFieldIds, typeDefinitions],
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

            <OutgoingDialogFields
              visibleSlots={visibleSlots}
              typeDefinitions={typeDefinitions}
              extraDefinitions={extraDefinitions}
              defsById={defsById}
              counterparty={counterparty}
              onCounterpartyChange={(ref) => {
                setCounterparty(ref);
                if (ref?.id !== counterparty?.id) setSigner(null);
              }}
              signer={signer}
              onSignerChange={setSigner}
              projectId={projectId}
              onProjectChange={setProjectId}
              mainFile={mainFile}
              onMainFileChange={setMainFile}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
              confidential={confidential}
              lockedConfidential={Boolean(replyTo?.confidential)}
              onConfidentialChange={setConfidential}
              customFields={customFields}
              onCustomFieldChange={(fieldId, next) => {
                setCustomFields((prev) => {
                  const updated = { ...prev };
                  if (next === null) delete updated[fieldId];
                  else updated[fieldId] = next;
                  return updated;
                });
              }}
              submitting={submitting}
            />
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
