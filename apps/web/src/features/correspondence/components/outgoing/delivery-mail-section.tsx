import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, TriangleAlert, Upload, X } from 'lucide-react';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { useCounterpartyCard } from '../../../../shared/counterparties/queries.js';
import { formatBytes } from '../../../../shared/lib/format.js';
import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { useUploadLetterAttachments } from '../../api/letters-outgoing-mutations.js';
import { formatIsoDate } from '../../lib/letter-format.js';

const t = ui.letters.outgoing;
const MAX_EMAIL_BYTES = 50 * 1024 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Секция окна `delivery_mail` (#464): отправка зарегистрированного исходящего
 * по электронной почте.
 * - Проверяет настроенность почты и наличие скана бумажной подписи (с кнопкой
 *   быстрой загрузки скана прямо в окне);
 * - Подтягивает email-адреса контактов корреспондента (отмечает адресата);
 * - Позволяет добавить адреса «Кому» / «Копия», поправить тему/текст и выбрать
 *   вложения с контролем суммарного лимита 50 МБ.
 */
export function DeliveryMailSection({
  letter,
  ctl,
}: {
  letter: LetterDetail;
  ctl: WindowSectionControl;
}) {
  const { data: counterpartyCard } = useCounterpartyCard(letter.counterparty?.id ?? '');
  const uploadScan = useUploadLetterAttachments(letter.id);
  const scanInputRef = useRef<HTMLInputElement>(null);

  const contactEmails = useMemo(() => {
    const list: { email: string; label: string; isSigner: boolean }[] = [];
    for (const person of counterpartyCard?.contactPersons ?? []) {
      if (person.archivedAt !== null || !person.email?.trim()) continue;
      list.push({
        email: person.email.trim(),
        label: person.fullName,
        isSigner: person.id === letter.signer?.id,
      });
    }
    return list;
  }, [counterpartyCard, letter.signer?.id]);

  const initialTo = useMemo(() => {
    if (letter.sentToEmails?.to?.length) return letter.sentToEmails.to;
    const signerEmail = contactEmails.find((c) => c.isSigner)?.email;
    return signerEmail ? [signerEmail] : contactEmails[0] ? [contactEmails[0].email] : [];
  }, [contactEmails, letter.sentToEmails]);

  const [to, setTo] = useState<string[]>(initialTo);
  const [cc, setCc] = useState<string[]>(letter.sentToEmails?.cc ?? []);
  const [toDraft, setToDraft] = useState('');
  const [ccDraft, setCcDraft] = useState('');
  const [touchedTo, setTouchedTo] = useState(false);

  // Как только догрузились контакты контрагента, предзаполняем «Кому», если пользователь ещё не правил.
  useEffect(() => {
    if (!touchedTo && to.length === 0 && initialTo.length > 0) {
      setTo(initialTo);
    }
  }, [initialTo, to.length, touchedTo]);

  const regDateStr = letter.regDate ? formatIsoDate(letter.regDate) : '';
  const defaultSubject = [
    letter.regNumber && regDateStr ? `${letter.regNumber} от ${regDateStr}` : letter.regNumber,
    letter.subject,
  ]
    .filter(Boolean)
    .join('. ');
  const defaultBody = t.sendMailDefaultBody(letter.regNumber, regDateStr || null);

  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState(defaultBody);

  const sendableFiles = useMemo(
    () =>
      letter.attachments.filter(
        (a) => a.role === 'signed_scan' || a.role === 'main' || a.role === 'attachment',
      ),
    [letter.attachments],
  );
  const hasSignedScan = sendableFiles.some((a) => a.role === 'signed_scan');
  const needsSignedScan = letter.signMethod === 'paper' && !hasSignedScan;

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    sendableFiles.filter((a) => a.role === 'signed_scan' || a.role === 'main').map((a) => a.id),
  );

  // При загрузке нового скана подписи прямо из окна — автоматически включаем его в отправку.
  useEffect(() => {
    const scan = sendableFiles.find((a) => a.role === 'signed_scan');
    if (scan && !selectedIds.includes(scan.id)) {
      setSelectedIds((prev) => [scan.id, ...prev]);
    }
  }, [sendableFiles, selectedIds]);

  const totalBytes = useMemo(
    () =>
      sendableFiles
        .filter((a) => selectedIds.includes(a.id))
        .reduce((sum, file) => sum + file.size, 0),
    [selectedIds, sendableFiles],
  );
  const overLimit = totalBytes > MAX_EMAIL_BYTES;

  useEffect(() => {
    const valid =
      Boolean(letter.mailSendConfigured) &&
      !needsSignedScan &&
      !overLimit &&
      to.length > 0 &&
      subject.trim().length > 0 &&
      body.trim().length > 0;
    ctl.setDeliveryMail(
      valid
        ? {
            to,
            ...(cc.length > 0 ? { cc } : {}),
            subject: subject.trim(),
            body: body.trim(),
            attachmentIds: selectedIds,
          }
        : null,
    );
  }, [
    body,
    cc,
    ctl,
    letter.mailSendConfigured,
    needsSignedScan,
    overLimit,
    selectedIds,
    subject,
    to,
  ]);

  const addAddress = (
    raw: string,
    list: string[],
    setter: (next: string[]) => void,
    clear: () => void,
  ) => {
    const email = raw.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return;
    if (!list.includes(email)) setter([...list, email]);
    clear();
  };

  const toggleAttachment = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="flex flex-col gap-3">
      {!letter.mailSendConfigured ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
          <span>{t.sendMailNotConfigured}</span>
        </div>
      ) : null}

      {needsSignedScan ? (
        <div className="flex items-center justify-between gap-3 rounded-[10px] border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
          <span className="flex items-start gap-2">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
            <span>{t.signedScanRequired}</span>
          </span>
          <input
            ref={scanInputRef}
            type="file"
            accept=".pdf,image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadScan.mutate({ role: 'signed_scan', files: [file] });
              e.target.value = '';
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={uploadScan.isPending || ctl.disabled}
            onClick={() => scanInputRef.current?.click()}
            className="shrink-0"
          >
            <Upload className="size-3.5" data-icon="inline-start" />
            {t.uploadSignedScan}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">
          {t.sendMailTo}
          <span className="ml-0.5 text-primary">*</span>
        </span>
        {contactEmails.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {contactEmails.map((item) => {
              const active = to.includes(item.email);
              return (
                <button
                  key={item.email}
                  type="button"
                  disabled={ctl.disabled}
                  onClick={() => {
                    setTouchedTo(true);
                    setTo((prev) =>
                      prev.includes(item.email)
                        ? prev.filter((x) => x !== item.email)
                        : [...prev, item.email],
                    );
                  }}
                  className={`rounded-md border px-2 py-0.5 text-xs transition-colors ${
                    active
                      ? 'border-primary bg-primary/10 text-foreground'
                      : 'border-border text-muted-foreground hover:bg-accent'
                  }`}
                >
                  {item.label} ({item.email})
                </button>
              );
            })}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-1.5">
          {to.map((email) => (
            <span
              key={email}
              className="inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground"
            >
              {email}
              <button
                type="button"
                disabled={ctl.disabled}
                aria-label={`${t.removeAttachment}: ${email}`}
                onClick={() => {
                  setTouchedTo(true);
                  setTo((prev) => prev.filter((x) => x !== email));
                }}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-1.5">
          <Input
            value={toDraft}
            disabled={ctl.disabled}
            onChange={(e) => setToDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setTouchedTo(true);
                addAddress(toDraft, to, setTo, () => setToDraft(''));
              }
            }}
            placeholder={t.sendMailAddEmail}
            className="h-8 text-sm"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={ctl.disabled || !EMAIL_RE.test(toDraft.trim())}
            onClick={() => {
              setTouchedTo(true);
              addAddress(toDraft, to, setTo, () => setToDraft(''));
            }}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">{t.sendMailCc}</span>
        {cc.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {cc.map((email) => (
              <span
                key={email}
                className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground"
              >
                {email}
                <button
                  type="button"
                  disabled={ctl.disabled}
                  onClick={() => setCc((prev) => prev.filter((x) => x !== email))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="flex gap-1.5">
          <Input
            value={ccDraft}
            disabled={ctl.disabled}
            onChange={(e) => setCcDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addAddress(ccDraft, cc, setCc, () => setCcDraft(''));
              }
            }}
            placeholder={t.sendMailAddEmail}
            className="h-8 text-sm"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={ctl.disabled || !EMAIL_RE.test(ccDraft.trim())}
            onClick={() => addAddress(ccDraft, cc, setCc, () => setCcDraft(''))}
          >
            <Plus className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t.sendMailSubject}
          <span className="ml-0.5 text-primary">*</span>
        </span>
        <Input
          value={subject}
          disabled={ctl.disabled}
          onChange={(e) => setSubject(e.target.value)}
          className="h-8 text-sm"
        />
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t.sendMailBody}
          <span className="ml-0.5 text-primary">*</span>
        </span>
        <Textarea
          value={body}
          disabled={ctl.disabled}
          onChange={(e) => setBody(e.target.value)}
          rows={3}
          className="text-sm"
        />
      </div>

      {sendableFiles.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium">{t.sendMailAttachments}</span>
            <span
              className={
                overLimit ? 'font-mono text-danger tabular-nums' : 'font-mono tabular-nums'
              }
            >
              {`${formatBytes(totalBytes)} / ${formatBytes(MAX_EMAIL_BYTES)}`}
            </span>
          </div>
          <div className="flex flex-col gap-1 rounded-[10px] border border-border p-2">
            {sendableFiles.map((file) => (
              <label
                key={file.id}
                className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-accent/50"
              >
                <Checkbox
                  checked={selectedIds.includes(file.id)}
                  disabled={ctl.disabled}
                  onCheckedChange={() => toggleAttachment(file.id)}
                />
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                {file.role === 'signed_scan' ? (
                  <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                    {t.signedScanRole}
                  </span>
                ) : null}
                <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {formatBytes(file.size)}
                </span>
              </label>
            ))}
          </div>
          {overLimit ? <p className="text-xs text-danger">{t.sendMailLargeWarning}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
