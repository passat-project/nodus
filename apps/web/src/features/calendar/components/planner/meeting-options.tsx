import { MEETING_LIMITS, Permission, ui, type CreateMeetingBody } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Textarea } from '@nodus/ui/components/textarea';

import { useModuleEnabled } from '../../../../shared/api/module-available.js';
import { useAuthStore } from '../../../../shared/auth-store.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';
import { ProjectPicker } from '../../../../shared/ui/project-picker.js';
import type { PatchMeeting } from '../../lib/meeting-draft.js';

export function MeetingOptions({
  draft,
  patch,
  invalidUrl,
}: {
  draft: CreateMeetingBody;
  patch: PatchMeeting;
  invalidUrl: boolean;
}) {
  const t = ui.calendar.meetings;
  const projects = useModuleEnabled('projects', 'projects');
  const canPublish = useAuthStore((s) =>
    s.user?.permissions.some(
      (p) => p === Permission.CALENDAR_COMPANY_EVENTS || p === Permission.CALENDAR_MANAGE_ALL,
    ),
  );
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <PanelField label={t.call}>
          <Input
            className="h-8"
            type="url"
            inputMode="url"
            aria-label={t.call}
            aria-invalid={invalidUrl}
            maxLength={MEETING_LIMITS.url}
            value={draft.meetingUrl ?? ''}
            onChange={(e) => patch({ meetingUrl: e.target.value || null })}
          />
        </PanelField>
        {projects ? (
          <PanelField label={t.project}>
            <ProjectPicker
              value={draft.projectId ?? undefined}
              ariaLabel={t.project}
              onChange={(id) => patch({ projectId: id ?? null })}
            />
          </PanelField>
        ) : null}
      </div>
      <PanelField label={t.description}>
        <Textarea
          value={draft.description ?? ''}
          maxLength={MEETING_LIMITS.description}
          aria-label={t.description}
          placeholder={t.descriptionHint}
          onChange={(e) => patch({ description: e.target.value || null })}
        />
      </PanelField>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {canPublish ? (
          <SwitchRow
            title={t.companyEvent}
            hint={t.companyHint}
            checked={draft.isCompanyEvent}
            onChange={(checked) => patch({ isCompanyEvent: checked, visibility: 'default' })}
          />
        ) : null}
        <SwitchRow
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
