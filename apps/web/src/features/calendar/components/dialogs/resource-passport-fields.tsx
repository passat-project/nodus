import { ui, type ResourceType } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';

import { DateTimePicker } from '../../../../shared/ui/date-time-picker.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { PeoplePicker } from '../../../../shared/ui/people-picker.js';

/** Значения формы паспорта ресурса (цвет всегда наследуется от типа ресурса). */
export interface ResourcePassportValues {
  typeId: string;
  name: string;
  subtitle: string;
  description: string;
  quantity: number;
  ownerUserId: string | null;
  status: 'available' | 'maintenance';
  statusReason: string;
  unavailableUntil: Date | null;
}

/** Поля диалога «Паспорт ресурса» (вынесены по I5). */
export function ResourcePassportFields({
  values,
  isEdit,
  selectableTypes,
  allowQuantityPool,
  ownerName,
  onChange,
}: {
  values: ResourcePassportValues;
  isEdit: boolean;
  selectableTypes: readonly ResourceType[];
  allowQuantityPool: boolean;
  ownerName: string | null;
  onChange: (patch: Partial<ResourcePassportValues>) => void;
}) {
  const t = ui.calendar.resourceDialog;
  return (
    <div className="flex flex-col gap-3.5">
      <PanelField label={t.typeLabel}>
        <Select
          value={values.typeId}
          disabled={isEdit}
          onValueChange={(typeId) => onChange({ typeId })}
        >
          <SelectTrigger className="h-8 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {selectableTypes.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PanelField>

      <PanelField label={t.nameLabel}>
        <Input
          value={values.name}
          onChange={(e) => onChange({ name: e.target.value })}
          placeholder={t.namePlaceholder}
          className="h-8 shrink-0"
          autoFocus
        />
      </PanelField>

      <PanelField label={t.subtitleLabel}>
        <Input
          value={values.subtitle}
          onChange={(e) => onChange({ subtitle: e.target.value })}
          placeholder={t.subtitlePlaceholder}
          className="h-8 shrink-0"
        />
      </PanelField>

      <PanelField label={t.descriptionLabel}>
        <Textarea
          value={values.description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder={t.descriptionPlaceholder}
          rows={2}
        />
      </PanelField>

      {allowQuantityPool ? (
        <PanelField label={t.quantityLabel}>
          <Input
            type="number"
            min={1}
            max={50}
            value={values.quantity}
            onChange={(e) =>
              onChange({ quantity: Math.min(50, Math.max(1, Number(e.target.value) || 1)) })
            }
            className="h-8 shrink-0 font-mono tabular-nums"
          />
        </PanelField>
      ) : null}

      <PanelField label={t.ownerLabel}>
        <PeoplePicker
          selectedIds={values.ownerUserId ? [values.ownerUserId] : []}
          ariaLabel={t.ownerLabel}
          onToggle={(uid) => onChange({ ownerUserId: values.ownerUserId === uid ? null : uid })}
        >
          <button
            type="button"
            className="flex h-8 w-full items-center justify-between rounded-lg border border-input bg-card px-2.5 text-left text-sm hover:bg-accent/40"
          >
            <span className={ownerName ? 'text-foreground' : 'text-muted-foreground'}>
              {ownerName ?? t.ownerPlaceholder}
            </span>
          </button>
        </PeoplePicker>
      </PanelField>

      <PanelField label={t.statusLabel}>
        <Select
          value={values.status}
          onValueChange={(v) => onChange({ status: v as 'available' | 'maintenance' })}
        >
          <SelectTrigger className="h-8 w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="available">{ui.calendar.resources.statusAvailable}</SelectItem>
            <SelectItem value="maintenance">{ui.calendar.resources.statusMaintenance}</SelectItem>
          </SelectContent>
        </Select>
      </PanelField>

      {values.status === 'maintenance' ? (
        <div className="flex flex-col gap-3 rounded-lg bg-warning/10 p-3">
          <p className="text-xs text-foreground">{t.maintenanceWarning}</p>
          <Input
            value={values.statusReason}
            onChange={(e) => onChange({ statusReason: e.target.value })}
            placeholder={t.statusReasonPlaceholder}
            className="h-8 bg-card"
          />
          <DateTimePicker
            value={values.unavailableUntil}
            onChange={(unavailableUntil) => onChange({ unavailableUntil })}
            ariaLabel={t.unavailableUntilLabel}
            placeholder={t.unavailableUntilLabel}
          />
        </div>
      ) : null}
    </div>
  );
}
