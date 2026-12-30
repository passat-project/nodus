import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import type {
  ContactRef,
  CounterpartyRef,
  CustomFieldValues,
  LetterDetail,
} from '@nodus/contracts';
import { bindingsOf, creationSlots, effectiveCreationForm, ui } from '@nodus/contracts';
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

import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../../shared/api/projects-list.js';
import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FormFieldShell } from '../../../../shared/forms/form-grid.js';
import { useIsMobile } from '../../../../shared/lib/use-mobile.js';
import { applyLetter, letterErrorText } from '../../api/letters-cache.js';
import { useCreateOutgoingLetter } from '../../api/letters-outgoing-mutations.js';
import { useLetterTypes } from '../../api/letters-queries.js';
import { OutgoingDialogFields } from './outgoing-dialog-fields.js';
import {
  isOutgoingFormValid,
  replySubjectOf,
  uploadOutgoingDraftFiles,
  type ReplyToSelection,
} from './outgoing-reply-to-field.js';

const t = ui.letters.outgoing;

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
  const isMobile = useIsMobile();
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
  const [selectedReplyTo, setSelectedReplyTo] = useState<ReplyToSelection | null>(() =>
    replyTo
      ? {
          id: replyTo.id,
          regNumber: replyTo.regNumber,
          subject: replyTo.subject,
          confidential: replyTo.confidential,
        }
      : null,
  );
  const [confidential, setConfidential] = useState(() => Boolean(replyTo?.confidential));
  const [customFields, setCustomFields] = useState<CustomFieldValues>({});
  const [mainFile, setMainFile] = useState<File | null>(null);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  // Уже созданный черновик: повторный клик после сбоя загрузки догрузит файлы без дубля.
  const createdDraftRef = useRef<LetterDetail | null>(null);
  // Синхронная блокировка двойной отправки в одном тике до ре-рендера `submitting`.
  const submittingRef = useRef(false);

  const queryClient = useQueryClient();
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

  const canSubmit = useMemo(
    () =>
      isOutgoingFormValid({
        subject,
        visibleSlots,
        counterpartyId: counterparty?.id,
        signerId: signer?.id,
        projectId,
        replyToId: selectedReplyTo?.id,
        customFields,
      }),
    [
      counterparty?.id,
      customFields,
      projectId,
      selectedReplyTo?.id,
      signer?.id,
      subject,
      visibleSlots,
    ],
  );

  const submitting = createOutgoing.isPending || uploadingFiles;

  /** Закрытие диалога: заблокировано на время создания черновика и загрузки файлов. */
  const { data: projectsData } = useProjectsList({ enabled: open && projectsAvailable('letters') });
  // Письмо в закрытом проекте всегда конфиденциально (#2038); до загрузки списка фолбэк из replyTo.
  const projectVis =
    (projectId ? projectsData?.items.find((p) => p.id === projectId)?.visibility : undefined) ??
    (replyTo?.project?.id === projectId ? replyTo?.project?.visibility : undefined);
  const lockedConfidential = Boolean(selectedReplyTo?.confidential) || projectVis === 'secret';

  function handleOpenChange(next: boolean) {
    if (!next && (submitting || submittingRef.current)) return;
    if (!next) createdDraftRef.current = null;
    onOpenChange(next);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit || submitting || submittingRef.current) return;
    submittingRef.current = true;
    try {
      let created = createdDraftRef.current;
      if (!created) {
        created = await createOutgoing.mutateAsync({
          ...(activeType ? { typeId: activeType.id } : {}),
          subject: subject.trim(),
          counterpartyId: counterparty?.id ?? null,
          signerId: signer?.id ?? null,
          projectId,
          ...(selectedReplyTo ? { replyToLetterId: selectedReplyTo.id } : {}),
          confidential: lockedConfidential ? true : confidential,
          ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
        });
        createdDraftRef.current = created;
      }
      if (mainFile || attachments.length > 0) {
        setUploadingFiles(true);
        try {
          const latest = await uploadOutgoingDraftFiles(created, mainFile, attachments, (saved) => {
            createdDraftRef.current = saved;
            applyLetter(queryClient, saved);
            setMainFile(null);
          });
          applyLetter(queryClient, latest);
          created = latest;
        } catch (error) {
          toast.error(letterErrorText(error));
          return;
        }
      }
      createdDraftRef.current = null;
      onOpenChange(false);
      onCreated(created);
    } catch {
      // Ошибку создания черновика показывает `useCreateOutgoingLetter.onError`.
    } finally {
      setUploadingFiles(false);
      submittingRef.current = false;
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (submitting || submittingRef.current) event.preventDefault();
        }}
        className="flex max-h-[92vh] max-w-[560px] flex-col gap-3 overflow-hidden rounded-[14px] p-5 sm:max-w-[560px]"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{replyTo ? t.replyTitle : t.createTitle}</DialogTitle>
          <DialogDescription className={replyTo ? undefined : 'sr-only'}>
            {replyTo
              ? `${t.replyToLabel}: ${replyTo.regNumber ?? replyTo.subject ?? ''}`
              : t.subjectPlaceholder}
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        >
          {/* pb-2.5 + px-1: поглощает хитбокс Switch (after:-inset-y-2/-inset-x-3),
              чтобы не появлялся ложный скроллбар на несколько пикселей. */}
          <div
            data-mobile-form-body=""
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-x-hidden overflow-y-auto px-1 pt-0.5 pb-2.5"
          >
            {outgoingTypes.length > 1 ? (
              <FormFieldShell label={ui.letters.fields.type}>
                <Select
                  value={activeType?.id ?? ''}
                  disabled={submitting}
                  onValueChange={(nextTypeId) => {
                    setTypeId(nextTypeId);
                    setCustomFields({});
                  }}
                >
                  <SelectTrigger className="h-8 w-full text-sm">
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
              </FormFieldShell>
            ) : null}

            <FormFieldShell label={ui.letters.fields.subject} required>
              <Input
                autoFocus={!isMobile}
                value={subject}
                disabled={submitting}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t.subjectPlaceholder}
                aria-label={ui.letters.fields.subject}
                className="h-8 text-sm"
              />
            </FormFieldShell>

            <OutgoingDialogFields
              visibleSlots={visibleSlots}
              typeDefinitions={typeDefinitions}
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
              replyTo={selectedReplyTo}
              replyToLocked={Boolean(replyTo)}
              onReplyToChange={setSelectedReplyTo}
              mainFile={mainFile}
              onMainFileChange={setMainFile}
              attachments={attachments}
              onAttachmentsChange={setAttachments}
              confidential={confidential}
              lockedConfidential={lockedConfidential}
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
              onClick={() => handleOpenChange(false)}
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
