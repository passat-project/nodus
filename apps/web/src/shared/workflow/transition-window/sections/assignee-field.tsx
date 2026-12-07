import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { useActiveUsersList } from '../../../api/users-list.js';
import { PeoplePicker } from '../../../ui/people-picker.js';
import type { WindowFieldValues } from '../window-context.js';

/** Ответственный задачи в окне перевода: один сотрудник из активных. */
export function AssigneeField({
  value,
  editable,
  onChange,
}: {
  value: string | null;
  editable: boolean;
  onChange: (next: Partial<WindowFieldValues>) => void;
}) {
  const { data } = useActiveUsersList();
  const current = value ? data?.items.find((u) => u.id === value) : undefined;
  return (
    <PeoplePicker
      selectedIds={value ? [value] : []}
      onToggle={(userId) => onChange({ assigneeId: userId })}
      ariaLabel={ui.tasks.assignee}
      width="field"
    >
      <Button type="button" variant="outline" disabled={!editable} className="justify-start">
        {current ? current.displayName : ui.common.notSet}
      </Button>
    </PeoplePicker>
  );
}
