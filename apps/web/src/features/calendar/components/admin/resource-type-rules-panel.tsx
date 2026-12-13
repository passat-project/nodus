import { useMemo } from 'react';
import { ui, type ResourceType, type ResourceTypeDefaultScale } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { ColorSwatchRow } from '../../../../shared/ui/color-swatch-row.js';
import { IconPickPopover } from '../../../../shared/ui/icon-pick-popover.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { RESOURCE_ICON_LIST, RESOURCE_TONES, resourceToneOf } from '../../lib/resource-visual.js';

/** Черновик правил типа ресурса для раздела «Правила». */
export interface ResourceTypeRulesDraft {
  name: string;
  icon: string;
  color: string;
  defaultScale: ResourceTypeDefaultScale;
  allowOpenEnded: boolean;
  allowQuantityPool: boolean;
  bookableInMeeting: boolean;
  requiresApproval: boolean;
  linkedResourceTypeId: string | null;
  linkedResourceOptional: boolean;
}

/** Значение-заглушка для Select, когда связанный тип ресурса не выбран. */
const NONE_LINKED = '__none__';

/** Ключи палитры цветов типов ресурсов для штатного `ColorSwatchRow`. */
const TONE_KEYS = RESOURCE_TONES.map((tone) => tone.key);

/**
 * Раздел «Правила» окна настроек типа ресурса (`Автоматизация → Ресурсы`, #470):
 * собран строго на штатных примитивах Nodus (`PanelField`, `IconPickPopover`,
 * `ColorSwatchRow`, `SwitchRow` из `panel-kit.tsx`) — без двойных бордеров
 * и с ровным выравниванием тумблеров по первой строке заголовка.
 */
export function ResourceTypeRulesPanel({
  draft,
  allTypes,
  currentTypeId,
  readOnly,
  onChange,
}: {
  draft: ResourceTypeRulesDraft;
  allTypes: readonly ResourceType[];
  currentTypeId: string;
  readOnly: boolean;
  onChange: (patch: Partial<ResourceTypeRulesDraft>) => void;
}) {
  const f = ui.calendar.admin.fields;
  const s = ui.calendar.resources.scales;
  const linkableTypes = allTypes.filter(
    (type) => type.id !== currentTypeId && type.archivedAt === null,
  );
  const iconOptions = useMemo(
    () =>
      RESOURCE_ICON_LIST.map(({ name, label, Icon }) => ({
        value: name,
        label,
        glyph: <Icon className="size-4" strokeWidth={1.75} />,
      })),
    [],
  );

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <PanelField label={f.name}>
          <Input
            value={draft.name}
            disabled={readOnly}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder={f.namePlaceholder}
            className="h-8 shrink-0"
          />
        </PanelField>

        <PanelField label={f.defaultScale}>
          <Select
            value={draft.defaultScale}
            disabled={readOnly}
            onValueChange={(val) => onChange({ defaultScale: val as ResourceTypeDefaultScale })}
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="day">{s.day}</SelectItem>
              <SelectItem value="week">{s.week}</SelectItem>
              <SelectItem value="month">{s.month}</SelectItem>
            </SelectContent>
          </Select>
        </PanelField>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <PanelField label={f.icon}>
          <IconPickPopover
            value={draft.icon}
            ariaLabel={f.icon}
            options={iconOptions}
            disabled={readOnly}
            onSelect={(icon) => onChange({ icon })}
          />
        </PanelField>

        <PanelField label={f.color}>
          <div className="flex h-8 items-center">
            <ColorSwatchRow
              ariaLabel={f.color}
              value={draft.color}
              options={TONE_KEYS}
              swatchOf={(key) => resourceToneOf(key).dot}
              nameOf={(key) => resourceToneOf(key).label}
              disabled={readOnly}
              onSelect={(color) => onChange({ color })}
            />
          </div>
        </PanelField>
      </div>

      <div className="flex flex-col gap-3.5 pt-1">
        <SwitchRow
          title={f.allowOpenEnded}
          hint={f.allowOpenEndedHint}
          checked={draft.allowOpenEnded}
          disabled={readOnly}
          onChange={(allowOpenEnded) => onChange({ allowOpenEnded })}
        />
        <SwitchRow
          title={f.allowQuantityPool}
          hint={f.allowQuantityPoolHint}
          checked={draft.allowQuantityPool}
          disabled={readOnly}
          onChange={(allowQuantityPool) => onChange({ allowQuantityPool })}
        />
        <SwitchRow
          title={f.bookableInMeeting}
          hint={f.bookableInMeetingHint}
          checked={draft.bookableInMeeting}
          disabled={readOnly}
          onChange={(bookableInMeeting) => onChange({ bookableInMeeting })}
        />
        <SwitchRow
          title={f.requiresApproval}
          hint={f.requiresApprovalHint}
          checked={draft.requiresApproval}
          disabled={readOnly}
          onChange={(requiresApproval) => onChange({ requiresApproval })}
        />
      </div>

      <div className="flex flex-col gap-3.5 pt-1">
        <PanelField label={f.linkedResourceType}>
          <Select
            value={draft.linkedResourceTypeId ?? NONE_LINKED}
            disabled={readOnly}
            onValueChange={(val) =>
              onChange({ linkedResourceTypeId: val === NONE_LINKED ? null : val })
            }
          >
            <SelectTrigger className="h-8 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={NONE_LINKED}>{f.linkedResourceNone}</SelectItem>
              {linkableTypes.map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PanelField>

        {draft.linkedResourceTypeId ? (
          <SwitchRow
            title={f.linkedResourceOptional}
            hint={f.linkedResourceOptionalHint}
            checked={draft.linkedResourceOptional}
            disabled={readOnly}
            onChange={(linkedResourceOptional) => onChange({ linkedResourceOptional })}
          />
        ) : null}
      </div>
    </div>
  );
}
