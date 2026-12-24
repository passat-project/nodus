import { useState } from 'react';
import { Reply, Search, X } from 'lucide-react';
import type {
  CounterpartyRef,
  CreationFieldSlot,
  CustomFieldValues,
  LetterDetail,
} from '@nodus/contracts';
import { customFieldIdOfKey, isCreationValueFilled, ui } from '@nodus/contracts';

import { apiUpload } from '../../../../shared/api-client.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { OutgoingReplyPicker, type PickedReplyLetter } from './outgoing-reply-picker.js';

/** Проверяет заполненность всех обязательных полей формы создания исходящего письма. */
export function isOutgoingFormValid(params: {
  subject: string;
  visibleSlots: readonly CreationFieldSlot[];
  counterpartyId?: string;
  signerId?: string;
  projectId: string | null;
  replyToId?: string;
  customFields: CustomFieldValues;
}): boolean {
  if (!params.subject.trim()) return false;
  for (const slot of params.visibleSlots) {
    if (!slot.required || slot.key === 'mainDocument' || slot.key === 'attachments') continue;
    const cfId = customFieldIdOfKey(slot.key);
    const val =
      slot.key === 'counterparty'
        ? params.counterpartyId
        : slot.key === 'signer'
          ? params.signerId
          : slot.key === 'project'
            ? params.projectId
            : slot.key === 'replyTo'
              ? params.replyToId
              : cfId
                ? params.customFields[cfId]
                : true;
    if (!isCreationValueFilled(slot.key, val)) return false;
  }
  return true;
}

/** Собирает тему ответа по входящему: «На № … от … . <тема>». */
export function replySubjectOf(replyTo: LetterDetail): string {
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

/** Догружает основной документ и приложения сразу после создания черновика исходящего. */
export async function uploadOutgoingDraftFiles(
  created: LetterDetail,
  mainFile: File | null,
  attachments: readonly File[],
  onMainUploaded?: (latest: LetterDetail) => void,
): Promise<LetterDetail> {
  let latest = created;
  if (mainFile) {
    const fd = new FormData();
    fd.append('role', 'main');
    fd.append('files', mainFile, mainFile.name);
    latest = await apiUpload<LetterDetail>(`/letters/${latest.id}/attachments`, fd, {
      mswBypassIfLive: 'letters',
    });
    onMainUploaded?.(latest);
  }
  if (attachments.length > 0) {
    const fd = new FormData();
    fd.append('role', 'attachment');
    for (const file of attachments) fd.append('files', file, file.name);
    latest = await apiUpload<LetterDetail>(`/letters/${latest.id}/attachments`, fd, {
      mswBypassIfLive: 'letters',
    });
  }
  return latest;
}

/** Минимум данных о выбранном письме «В ответ на» для диалога создания исходящего (#464). */
export interface ReplyToSelection {
  id: string;
  regNumber: string | null;
  subject: string | null;
  confidential: boolean;
}

/**
 * Поле выбора письма «В ответ на» в форме создания исходящего (#464):
 * - если письмо зафиксировано кнопкой «Ответить» (`locked = true`) — показывает
 *   карточку без очистки;
 * - иначе открывает справа широкую выезжающую панель `OutgoingReplyPicker` с
 *   серверным поиском, воронкой системных фильтров (без ответа, корреспондент,
 *   проект, дата регистрации) и постраничной подгрузкой — рассчитано на тысячи писем.
 */
export function OutgoingReplyToField({
  value,
  counterparty,
  projectId,
  locked,
  disabled,
  onChange,
  onPickMeta,
}: {
  value: ReplyToSelection | null;
  /** Выбранный корреспондент формы — предзаполняет фильтр при открытии панели. */
  counterparty?: CounterpartyRef | null;
  /** Выбранный проект формы — предзаполняет фильтр при открытии панели. */
  projectId?: string | null;
  locked: boolean;
  disabled: boolean;
  onChange: (next: ReplyToSelection | null) => void;
  /** Автоподстановка корреспондента и проекта, если в форме они ещё не выбраны. */
  onPickMeta?: (picked: PickedReplyLetter) => void;
}) {
  const [open, setOpen] = useState(false);
  const handlePick = (picked: PickedReplyLetter) => {
    onChange({
      id: picked.id,
      regNumber: picked.regNumber,
      subject: picked.subject,
      confidential: picked.confidential,
    });
    onPickMeta?.(picked);
  };

  return (
    <>
      {value ? (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs">
          <Reply className="size-3.5 shrink-0 text-primary" />
          <button
            type="button"
            disabled={locked || disabled}
            onClick={() => setOpen(true)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-default"
          >
            <span className="shrink-0 font-medium text-foreground">
              {value.regNumber ?? ui.letters.noNumber}
            </span>
            {value.subject ? (
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                — {value.subject}
              </span>
            ) : null}
          </button>
          {!locked && !disabled ? (
            <button
              type="button"
              aria-label={ui.common.close}
              onClick={() => onChange(null)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen(true)}
          className="flex h-8 w-full items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-left text-sm text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground disabled:opacity-50"
        >
          <Search className="size-3.5 shrink-0" />
          <span className="truncate">{ui.letters.outgoing.replyPickerPlaceholder}</span>
        </button>
      )}
      {!locked ? (
        <OutgoingReplyPicker
          open={open}
          onOpenChange={setOpen}
          counterparty={counterparty}
          projectId={projectId}
          selectedId={value?.id ?? null}
          onPick={handlePick}
        />
      ) : null}
    </>
  );
}
