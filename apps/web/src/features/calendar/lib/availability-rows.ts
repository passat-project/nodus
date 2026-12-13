import type { LucideIcon } from 'lucide-react';
import {
  ui,
  type CreateMeetingBody,
  type MeetingAvailability,
  type MeetingInterval,
  type Resource,
  type ResourceType,
  type UserRef,
} from '@nodus/contracts';

import { withoutPatronymic } from '../../../shared/lib/format.js';
import { resourceIconOf } from './resource-visual.js';

const t = ui.calendar.meetings;
const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

export interface AvailabilityRow {
  key: string;
  name: string;
  /** Значок ресурса; у сотрудника его нет — в строке стоит аватар. */
  icon?: LucideIcon;
  avatarUrl?: string | null;
  organizer: boolean;
  /** Проверка занятости по этой строке уже пришла. */
  known: boolean;
  busy: MeetingInterval[];
  away: MeetingInterval[];
  /** Состояние на выбранное время: подсказка строки и текст для читающих с экрана. */
  status: string | null;
  /** Бронь ресурса уйдёт на согласование. */
  approval: boolean;
}

export const overlaps = (a: MeetingInterval, b: MeetingInterval) =>
  Date.parse(a.startsAt) < Date.parse(b.endsAt) && Date.parse(a.endsAt) > Date.parse(b.startsAt);

const state = (free?: boolean) =>
  free === undefined ? null : free ? t.resourceFree : t.resourceBusy;

/**
 * Строки занятости собираются из черновика, а не из ответа сервера: участник или ресурс
 * появляется сразу после выбора, интервалы дорисовываются, когда приходит проверка.
 */
export function availabilityRows(
  draft: CreateMeetingBody,
  organizerId: string,
  names: Map<string, UserRef>,
  { types, resources }: { types: ResourceType[]; resources: Resource[] },
  data?: MeetingAvailability,
): AvailabilityRow[] {
  const rows: AvailabilityRow[] = [];
  for (const id of [organizerId, ...draft.attendeeIds]) {
    if (!id) continue;
    const user = names.get(id);
    const info = data?.users.find((u) => u.userId === id);
    const away = info?.absences.find((a) => overlaps(a, draft));
    const phrase = away ? ui.absences.phrases[away.type] : '';
    rows.push({
      key: id,
      name: withoutPatronymic(user?.displayName ?? t.deleted),
      avatarUrl: user?.avatarUrl ?? null,
      organizer: id === organizerId,
      known: !!info,
      busy: info?.busy ?? [],
      away: info?.absences ?? [],
      status: away
        ? away.endDate
          ? ui.absences.until(phrase, day.format(new Date(away.endDate)))
          : phrase
        : info?.busy.some((b) => overlaps(b, draft))
          ? t.busy
          : id === organizerId
            ? t.organizer
            : null,
      approval: false,
    });
  }
  for (const item of draft.resources) {
    const resource = resources.find((r) => r.id === item.resourceId);
    const type = types.find((t) => t.id === resource?.typeId);
    const info = data?.resources.find((r) => r.resourceId === item.resourceId);
    rows.push({
      key: item.resourceId,
      name: resource?.name ?? t.resourceUnavailable,
      icon: resourceIconOf(type?.icon),
      organizer: false,
      known: !!info,
      busy: info?.busy ?? [],
      away: [],
      status: state(info?.available),
      approval: !!type?.requiresApproval,
    });
    const linked = item.withLinked
      ? types.find((t) => t.id === type?.linkedResourceTypeId)
      : undefined;
    if (!linked) continue;
    const linkedId = item.linkedResourceId ?? info?.linked?.resourceId;
    rows.push({
      key: `${item.resourceId}:linked`,
      name: resources.find((r) => r.id === linkedId)?.name ?? linked.name,
      icon: resourceIconOf(linked.icon),
      organizer: false,
      known: !!info?.linked,
      busy: info?.linked?.busy ?? [],
      away: [],
      status: state(info?.linked?.available),
      approval: linked.requiresApproval,
    });
  }
  return rows;
}
