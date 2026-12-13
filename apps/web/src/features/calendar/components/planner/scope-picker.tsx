import { ui, type ResourceBookingScope } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';

export function ScopePicker({
  value,
  onChange,
  reply,
}: {
  value: ResourceBookingScope;
  onChange: (scope: ResourceBookingScope) => void;
  reply?: boolean;
}) {
  const t = ui.calendar.meetings;
  const label = reply ? t.responseScope : t.applyTo;
  return (
    <PanelField label={label}>
      <Select value={value} onValueChange={(v) => onChange(v as ResourceBookingScope)}>
        <SelectTrigger className="h-8 w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="w-auto min-w-48">
          <SelectGroup>
            <SelectItem value="this">{t.scope.this}</SelectItem>
            {!reply ? <SelectItem value="following">{t.scope.following}</SelectItem> : null}
            <SelectItem value="all">{t.scope.all}</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </PanelField>
  );
}
