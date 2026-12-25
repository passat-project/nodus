import { Box, ChevronDown, X } from 'lucide-react';
import { useState } from 'react';
import {
  MEETING_LIMITS,
  ui,
  type CreateMeetingBody,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type Meeting,
  type MeetingResourceInput,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge } from '@nodus/ui/components/count-badge';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { toast } from 'sonner';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FormGrid } from '../../../../shared/forms/form-grid.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import { bookingAllowed, type PatchMeeting } from '../../lib/meeting-draft.js';
import { resourceIconOf } from '../../lib/resource-visual.js';
import { resourceFormItems } from '../dialogs/resource-form-items.js';
import { CheckRow } from './check-row.js';
import { PLANNER_FIELD } from './meeting-guests.js';
import { MeetingResourcePicker } from './meeting-resource-picker.js';

const t = ui.calendar.meetings;
const VISIBLE = 2;
type Catalog = { types: ResourceType[]; resources: Resource[] };

/** Блок настроек ресурса: всегда рендерится для недоступного ресурса, связанного ресурса или полей формы. */
function ResourceSettings({
  value,
  catalog: { types, resources },
  catalogReady = true,
  definitions,
  onChange,
  remove,
}: {
  value: MeetingResourceInput;
  catalog: Catalog;
  catalogReady?: boolean;
  definitions: CustomFieldDefinition[];
  onChange: (v: MeetingResourceInput) => void;
  remove: () => void;
}) {
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const resource = resources.find((r) => r.id === value.resourceId);
  const unavailable = catalogReady && (!resource || !bookingAllowed(resource, types));
  const type = types.find((t) => t.id === resource?.typeId);
  const linked = types.find(
    (t) => t.id === type?.linkedResourceTypeId && t.viewer.canBook && !t.archivedAt,
  );
  const fields = resourceFormItems(
    type,
    definitions,
    value.customFields,
    refs,
    (customFields, nextRefs) => {
      setRefs(nextRefs);
      onChange({ ...value, customFields });
    },
  );
  const optional = !!linked && !!type?.linkedResourceOptional;
  const choice = !!linked && value.withLinked;
  if (!unavailable && !optional && !choice && !fields.length) return null;
  const Icon = resourceIconOf(type?.icon);
  const name = resource?.name ?? t.resourceUnavailable;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/60 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <Icon className="size-[0.8rem] shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-sm font-medium break-words">{name}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t.removeResource(name)}
          onClick={remove}
        >
          <X />
        </Button>
      </div>
      {unavailable ? (
        <p className="text-label text-danger">{t.resourceUnavailableHint}</p>
      ) : (
        <>
          {optional && linked ? (
            <CheckRow
              title={t.linked(linked.name)}
              checked={value.withLinked}
              hint={!value.withLinked && type?.code === 'vehicles' ? t.selfDrive : undefined}
              onChange={(checked) =>
                onChange({ ...value, withLinked: checked, linkedResourceId: null })
              }
            />
          ) : null}
          {choice && linked ? (
            <Select
              value={value.linkedResourceId ?? 'any'}
              onValueChange={(id) =>
                onChange({ ...value, linkedResourceId: id === 'any' ? null : id })
              }
            >
              <SelectTrigger className="h-8 w-full" aria-label={linked.name}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="any">{t.anyFree}</SelectItem>
                  {resources
                    .filter((r) => r.typeId === linked.id && bookingAllowed(r, types))
                    .map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.name}
                      </SelectItem>
                    ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : null}
          {fields.length ? <FormGrid items={fields} /> : null}
        </>
      )}
    </div>
  );
}

/** Секция выбора и настройки ресурсов встречи с отображением недоступных позиций для открепления. */
export function MeetingResources({
  draft,
  patch,
  catalog,
  catalogReady = true,
  meeting,
}: {
  draft: CreateMeetingBody;
  patch: PatchMeeting;
  catalog: Catalog;
  catalogReady?: boolean;
  meeting?: Meeting;
}) {
  const definitions = useCustomFieldDefinitions('resource', draft.resources.length > 0);
  const selected = draft.resources;
  if (!selected.length && !catalog.resources.some((r) => bookingAllowed(r, catalog.types)))
    return null;
  const without = (id: string) => selected.filter((r) => r.resourceId !== id);
  const chips = selected.slice(0, VISIBLE).map(({ resourceId }) => {
    const resource = catalog.resources.find((r) => r.id === resourceId);
    const type = catalog.types.find((t) => t.id === resource?.typeId);
    return { id: resourceId, name: resource?.name ?? t.resourceUnavailable, icon: type?.icon };
  });
  return (
    <>
      <PanelField label={t.resources}>
        <MeetingResourcePicker
          {...catalog}
          draft={draft}
          meeting={meeting}
          toggle={(resource, type) => {
            if (selected.some((r) => r.resourceId === resource.id)) {
              patch({ resources: without(resource.id) });
              return;
            }
            if (selected.length >= MEETING_LIMITS.resources) {
              toast.error(t.resourceLimit(MEETING_LIMITS.resources));
              return;
            }
            const linked = catalog.types.find((other) => other.id === type.linkedResourceTypeId);
            patch({
              resources: [
                ...selected,
                {
                  resourceId: resource.id,
                  withLinked: Boolean(linked?.viewer.canBook && !linked.archivedAt),
                  linkedResourceId: null,
                  customFields: {},
                },
              ],
            });
          }}
        >
          <button type="button" className={PLANNER_FIELD} data-meeting-resources>
            {chips.length ? (
              <span className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
                {chips.map((chip) => {
                  const Icon = resourceIconOf(chip.icon);
                  return (
                    <span key={chip.id} className="flex min-w-0 items-center gap-1.5">
                      <Icon className="size-[0.8rem] shrink-0 text-muted-foreground" />
                      <span className="truncate">{chip.name}</span>
                    </span>
                  );
                })}
                {selected.length > VISIBLE ? (
                  <CountBadge count={selected.length - VISIBLE} prefix="+" tone="muted" size="md" />
                ) : null}
              </span>
            ) : (
              <>
                <Box className="size-[0.8rem] shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 text-muted-foreground">{t.addResource}</span>
              </>
            )}
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </MeetingResourcePicker>
      </PanelField>
      {selected.map((item, i) => (
        <ResourceSettings
          key={item.resourceId}
          value={item}
          catalog={catalog}
          catalogReady={catalogReady}
          definitions={definitions.data ?? []}
          onChange={(value) =>
            patch({ resources: selected.map((r, index) => (index === i ? value : r)) })
          }
          remove={() => patch({ resources: without(item.resourceId) })}
        />
      ))}
    </>
  );
}
