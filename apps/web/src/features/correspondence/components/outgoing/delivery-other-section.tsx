import { useEffect, useState } from 'react';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';

import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { useDeliveryMethods } from '../../api/letters-queries.js';

const t = ui.letters.outgoing;

/** Возвращает сегодняшнюю локальную дату в формате `YYYY-MM-DD` для `<input type="date">`. */
function todayLocalDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Секция окна `delivery_other` (#464): фиксация отправки исходящего иным
 * способом (заказным с уведомлением, нарочным, курьером и т.п. из справочника
 * `delivery-method`) с датой и примечанием.
 */
export function DeliveryOtherSection({ ctl }: { ctl: WindowSectionControl }) {
  const { data: methods = [] } = useDeliveryMethods();
  const [sendMethodId, setSendMethodId] = useState<string>('');
  const [sentAtDate, setSentAtDate] = useState<string>(todayLocalDate);
  const [note, setNote] = useState('');

  const { setDeliveryOther } = ctl;
  useEffect(() => {
    const valid = sendMethodId.length > 0 && ISO_DATE_RE.test(sentAtDate);
    setDeliveryOther(
      valid
        ? {
            sendMethodId,
            sentAt: sentAtDate,
            ...(note.trim() ? { note: note.trim() } : {}),
          }
        : null,
    );
  }, [note, sendMethodId, sentAtDate, setDeliveryOther]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t.sendMethodLabel}
          <span className="ml-0.5 text-primary">*</span>
        </span>
        <Select value={sendMethodId} disabled={ctl.disabled} onValueChange={setSendMethodId}>
          <SelectTrigger className="h-8 text-sm">
            <SelectValue placeholder={t.sendMethodPlaceholder} />
          </SelectTrigger>
          <SelectContent>
            {methods.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t.sentAtLabel}
          <span className="ml-0.5 text-primary">*</span>
        </span>
        <Input
          type="date"
          value={sentAtDate}
          disabled={ctl.disabled}
          onChange={(e) => setSentAtDate(e.target.value)}
          className="h-8 font-mono text-sm tabular-nums"
        />
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{t.sendNoteLabel}</span>
        <Textarea
          value={note}
          disabled={ctl.disabled}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t.sendNotePlaceholder}
          rows={2}
          className="text-sm"
        />
      </div>
    </div>
  );
}
