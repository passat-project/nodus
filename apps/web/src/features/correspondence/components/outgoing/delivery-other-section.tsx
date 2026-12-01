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

/** Возвращает текущие локальные дату и время в формате `YYYY-MM-DDTHH:mm` для `<input type="datetime-local">`. */
function nowLocalInput(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/**
 * Секция окна `delivery_other` (#464): фиксация отправки исходящего иным
 * способом (заказным с уведомлением, нарочным, курьером и т.п. из справочника
 * `delivery-method`) с датой и примечанием.
 */
export function DeliveryOtherSection({ ctl }: { ctl: WindowSectionControl }) {
  const { data: methods = [] } = useDeliveryMethods();
  const [sendMethodId, setSendMethodId] = useState<string>('');
  const [sentAtLocal, setSentAtLocal] = useState<string>(nowLocalInput);
  const [note, setNote] = useState('');

  useEffect(() => {
    const parsedDate = sentAtLocal ? new Date(sentAtLocal) : null;
    const valid =
      sendMethodId.length > 0 && parsedDate !== null && !Number.isNaN(parsedDate.getTime());
    ctl.setDeliveryOther(
      valid
        ? {
            sendMethodId,
            sentAt: parsedDate!.toISOString(),
            ...(note.trim() ? { note: note.trim() } : {}),
          }
        : null,
    );
  }, [ctl, note, sendMethodId, sentAtLocal]);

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
          type="datetime-local"
          value={sentAtLocal}
          disabled={ctl.disabled}
          onChange={(e) => setSentAtLocal(e.target.value)}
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
