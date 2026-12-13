import { MEETING_LIMITS, Permission, ui, type CreateMeetingBody } from '@nodus/contracts';
import { Textarea } from '@nodus/ui/components/textarea';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import type { PatchMeeting } from '../../lib/meeting-draft.js';
import { CheckRow } from './check-row.js';

export function MeetingOptions({
  draft,
  patch,
}: {
  draft: CreateMeetingBody;
  patch: PatchMeeting;
}) {
  const t = ui.calendar.meetings;
  const canPublish = useAuthStore((s) =>
    s.user?.permissions.some(
      (p) => p === Permission.CALENDAR_COMPANY_EVENTS || p === Permission.CALENDAR_MANAGE_ALL,
    ),
  );
  return (
    <>
      <PanelField label={t.description}>
        <Textarea
          className="max-h-32"
          value={draft.description ?? ''}
          maxLength={MEETING_LIMITS.description}
          aria-label={t.description}
          placeholder={t.descriptionHint}
          onChange={(e) => patch({ description: e.target.value || null })}
        />
      </PanelField>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {canPublish ? (
          <CheckRow
            title={t.companyEvent}
            hint={t.companyHint}
            checked={draft.isCompanyEvent}
            onChange={(checked) => patch({ isCompanyEvent: checked, visibility: 'default' })}
          />
        ) : null}
        <CheckRow
          title={t.private}
          hint={t.privateHint}
          checked={draft.visibility === 'private'}
          disabled={draft.isCompanyEvent}
          onChange={(checked) => patch({ visibility: checked ? 'private' : 'default' })}
        />
      </div>
    </>
  );
}
