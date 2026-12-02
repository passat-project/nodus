import { useState } from 'react';
import { Reply, Search, X } from 'lucide-react';
import type { LetterDetail, LetterListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';

import { apiUpload } from '../../../../shared/api-client.js';
import { letterRows, useLettersInfinite } from '../../../../shared/api/letters-list.js';
import { useDebouncedValue } from '../../../../shared/lib/use-debounced-value.js';
import { formatIsoDate } from '../../lib/letter-format.js';
import { LetterPickRow } from '../card/letter-relation-pick.js';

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
): Promise<LetterDetail> {
  let latest = created;
  if (mainFile) {
    const fd = new FormData();
    fd.append('role', 'main');
    fd.append('files', mainFile, mainFile.name);
    latest = await apiUpload<LetterDetail>(`/letters/${latest.id}/attachments`, fd, {
      mswBypassIfLive: 'letters',
    });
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
 * если письмо зафиксировано кнопкой «Ответить» (`locked = true`) — показывает
 * карточку без очистки; иначе даёт поиск по видимым зарегистрированным письмам.
 */
export function OutgoingReplyToField({
  value,
  locked,
  disabled,
  onChange,
}: {
  value: ReplyToSelection | null;
  locked: boolean;
  disabled: boolean;
  onChange: (next: ReplyToSelection | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const search = useDebouncedValue(query.trim(), 250);
  const letters = useLettersInfinite(
    null,
    { search: search || undefined },
    { enabled: !locked && !value && (focused || search.length > 0) },
  );
  const results = letterRows(letters.data)
    .filter((item) => item.regNumber !== null)
    .slice(0, 6);

  if (value) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs">
        <Reply className="size-3.5 shrink-0 text-primary" />
        <span className="truncate font-medium text-foreground">
          {value.regNumber ?? ui.letters.noNumber}
        </span>
        {value.subject ? (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">— {value.subject}</span>
        ) : (
          <span className="flex-1" />
        )}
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
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          disabled={disabled}
          onFocus={() => setFocused(true)}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={ui.letters.relations.targetPlaceholder}
          className="h-8 pl-8 text-sm"
        />
      </div>
      {focused || search.length > 0 ? (
        <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md border border-border p-1">
          {results.map((item: LetterListItem) => (
            <button
              key={item.id}
              type="button"
              disabled={disabled}
              onClick={() => {
                onChange({
                  id: item.id,
                  regNumber: item.regNumber,
                  subject: item.subject,
                  confidential: item.confidential,
                });
                setQuery('');
                setFocused(false);
              }}
              className="flex items-center gap-2 rounded px-2 py-1 text-left transition-colors hover:bg-accent"
            >
              <LetterPickRow letter={item} />
            </button>
          ))}
          {results.length === 0 ? (
            <p className="px-2 py-2 text-center text-xs text-muted-foreground">
              {ui.filters.notFound}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
