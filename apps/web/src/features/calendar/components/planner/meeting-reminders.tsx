import { Bell, Plus, X } from 'lucide-react';
import { MEETING_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { reminderText } from '../../lib/meeting-draft.js';

const values = [0, 5, 10, 15, 30, 60, 120, 1440];

export function MeetingReminders({
  minutes,
  onChange,
}: {
  minutes: number[];
  onChange: (value: number[]) => void;
}) {
  const t = ui.calendar.meetings;
  return (
    <PanelField label={t.reminder}>
      <div className="flex flex-wrap items-center gap-1">
        {(minutes.length ? minutes : [null]).map((value, index) => (
          <div className="flex items-center" key={index}>
            <Select
              value={value === null ? 'none' : String(value)}
              onValueChange={(v) => {
                if (v === 'none') onChange([]);
                else {
                  const next = [...minutes];
                  next[index] = Number(v);
                  onChange(next);
                }
              }}
            >
              <SelectTrigger className="h-8 min-w-32" aria-label={t.reminder}>
                <Bell className="size-[0.8rem] text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="w-auto min-w-48">
                <SelectGroup>
                  {minutes.length <= 1 ? (
                    <SelectItem value="none">{t.noReminder}</SelectItem>
                  ) : null}
                  {values.map((n) => (
                    <SelectItem
                      key={n}
                      value={String(n)}
                      disabled={value !== n && minutes.includes(n)}
                    >
                      {reminderText(n)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {minutes.length > 1 ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={t.removeReminder}
                onClick={() => onChange(minutes.filter((n) => n !== value))}
              >
                <X />
              </Button>
            ) : null}
          </div>
        ))}
        {minutes.length > 0 && minutes.length < MEETING_LIMITS.reminders ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={t.addReminder}
            aria-label={t.addReminder}
            onClick={() =>
              onChange([...minutes, [15, 60, 1440].find((n) => !minutes.includes(n))!])
            }
          >
            <Plus />
          </Button>
        ) : null}
      </div>
    </PanelField>
  );
}
