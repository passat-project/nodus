import { X } from 'lucide-react';
import { useState } from 'react';
import {
  MEETING_LIMITS,
  ui,
  type CreateMeetingBody,
  type CustomFieldDefinition,
  type CustomFieldRef,
  type Meeting,
  type MeetingAvailability,
  type MeetingResourceInput,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { FormGrid } from '../../../../shared/forms/form-grid.js';
import { SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { bookingAllowed, type PatchMeeting } from '../../lib/meeting-draft.js';
import { resourceIconOf } from '../../lib/resource-visual.js';
import { resourceFormItems } from '../dialogs/resource-form-items.js';
import { MeetingResourcePicker } from './meeting-resource-picker.js';

const t = ui.calendar.meetings;
type Catalog = { types: ResourceType[]; resources: Resource[] };

function SelectedResource({
  value,
  catalog: { types, resources },
  definitions,
  info,
  onChange,
  remove,
}: {
  value: MeetingResourceInput;
  catalog: Catalog;
  definitions: CustomFieldDefinition[];
  info?: MeetingAvailability['resources'][number];
  onChange: (v: MeetingResourceInput) => void;
  remove: () => void;
}) {
  const [refs, setRefs] = useState<CustomFieldRef[]>([]);
  const resource = resources.find((r) => r.id === value.resourceId);
  const type = types.find((t) => t.id === resource?.typeId);
  const linked = types.find(
    (t) => t.id === type?.linkedResourceTypeId && t.viewer.canBook && !t.archivedAt,
  );
  const Icon = resourceIconOf(type?.icon);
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
  const free = info?.available && info.linked?.available !== false;
  const approval = type?.requiresApproval || (value.withLinked && linked?.requiresApproval);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-muted/60 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <Icon className="size-[0.8rem] shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium break-words">
            {resource?.name ?? t.resourceUnavailable}
          </span>
          {info ? (
            <NodeChip tone={free ? 'success' : 'danger'}>
              {free ? t.resourceFree : t.resourceBusy}
            </NodeChip>
          ) : null}
          {approval ? <span className="text-xs text-warning">{t.resourceApproval}</span> : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t.removeResource(resource?.name ?? '')}
          onClick={remove}
        >
          <X />
        </Button>
      </div>
      {linked && type?.linkedResourceOptional ? (
        <SwitchRow
          title={t.linked(linked.name)}
          checked={value.withLinked}
          hint={!value.withLinked && type.code === 'vehicles' ? t.selfDrive : undefined}
          onChange={(checked) =>
            onChange({ ...value, withLinked: checked, linkedResourceId: null })
          }
        />
      ) : null}
      {linked && value.withLinked ? (
        <Select
          value={value.linkedResourceId ?? 'any'}
          onValueChange={(id) => onChange({ ...value, linkedResourceId: id === 'any' ? null : id })}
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
    </div>
  );
}

export function MeetingResources({
  draft,
  patch,
  catalog,
  availability,
  meeting,
}: {
  draft: CreateMeetingBody;
  patch: PatchMeeting;
  catalog: Catalog;
  availability?: MeetingAvailability;
  meeting?: Meeting;
}) {
  const definitions = useCustomFieldDefinitions('resource', draft.resources.length > 0);
  const selected = draft.resources;
  if (!selected.length && !catalog.resources.some((r) => bookingAllowed(r, catalog.types)))
    return null;
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <NodeLabel label={t.resources} />
        {selected.length < MEETING_LIMITS.resources ? (
          <MeetingResourcePicker
            {...catalog}
            draft={draft}
            meeting={meeting}
            add={(resource, type) => {
              const linked = catalog.types.find((other) => other.id === type.linkedResourceTypeId);
              patch({
                resources: [
                  ...selected,
                  {
                    resourceId: resource.id,
                    withLinked: !!linked?.viewer.canBook,
                    linkedResourceId: null,
                    customFields: {},
                  },
                ],
              });
            }}
          />
        ) : null}
      </div>
      {selected.map((item, i) => (
        <SelectedResource
          key={item.resourceId}
          value={item}
          catalog={catalog}
          definitions={definitions.data ?? []}
          info={availability?.resources.find((r) => r.resourceId === item.resourceId)}
          onChange={(value) =>
            patch({ resources: selected.map((r, index) => (index === i ? value : r)) })
          }
          remove={() =>
            patch({ resources: selected.filter((r) => r.resourceId !== item.resourceId) })
          }
        />
      ))}
      {selected.length && draft.recurrence ? (
        <p className="text-xs text-muted-foreground">{t.horizon}</p>
      ) : null}
    </section>
  );
}
