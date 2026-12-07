import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

const t = ui.letters.outgoing;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Поле списка email-адресов с чипами и опциональными быстрыми контактами
 * корреспондента (#464). Используется в `DeliveryMailSection` для «Кому» и «Копия».
 */
export function EmailChipsField({
  label,
  required,
  emails,
  onChange,
  disabled,
  quickContacts,
  chipTone = 'secondary',
}: {
  label: string;
  required?: boolean;
  emails: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  quickContacts?: readonly { email: string; label: string }[];
  chipTone?: 'secondary' | 'muted';
}) {
  const [draft, setDraft] = useState('');

  const addDraft = () => {
    const email = draft.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return;
    if (!emails.includes(email)) onChange([...emails, email]);
    setDraft('');
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required ? <span className="ml-0.5 text-primary">*</span> : null}
      </span>
      {quickContacts && quickContacts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {quickContacts.map((item) => {
            const active = emails.includes(item.email);
            return (
              <button
                key={item.email}
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChange(
                    active ? emails.filter((x) => x !== item.email) : [...emails, item.email],
                  )
                }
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
      {emails.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {emails.map((email) => (
            <span
              key={email}
              className={
                chipTone === 'secondary'
                  ? 'inline-flex items-center gap-1 rounded-md bg-secondary px-2 py-0.5 font-mono text-xs text-secondary-foreground'
                  : 'inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground'
              }
            >
              {email}
              <button
                type="button"
                data-compact-btn=""
                disabled={disabled}
                aria-label={`${t.removeAttachment}: ${email}`}
                onClick={() => onChange(emails.filter((x) => x !== email))}
                className="inline-flex size-5 items-center justify-center rounded"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="flex gap-1.5">
        <Input
          value={draft}
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addDraft();
            }
          }}
          placeholder={t.sendMailAddEmail}
          className="h-8 text-sm"
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !EMAIL_RE.test(draft.trim())}
          onClick={addDraft}
        >
          <Plus className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
