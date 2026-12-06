import type { CustomFieldDefinition, CustomFieldValue, StepFieldWrite } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { CustomFieldEditor } from '../../../../../shared/custom-fields/value-editor.js';

/** Редактор статического значения поля в шаге `set_fields` (#634, #856):
 *  атрибут — штатным `CustomFieldEditor`, срок/крайний срок — датой, приоритет — списком. */
export function StepWriteConstantValue({
  write,
  definition,
  readOnly,
  onChange,
}: {
  write: StepFieldWrite;
  definition: CustomFieldDefinition | undefined;
  readOnly: boolean;
  onChange: (value: CustomFieldValue | null) => void;
}) {
  const s = ui.automation.steps;
  const value = write.value.kind === 'value' ? write.value.value : null;
  if (write.field === 'priority') {
    return (
      <Select
        value={typeof value === 'string' ? value : undefined}
        disabled={readOnly}
        onValueChange={(next) => onChange(next)}
      >
        <SelectTrigger className="w-44 min-w-0" aria-label={s.systemFields.priority}>
          <SelectValue placeholder={s.systemFields.priority} />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {(['low', 'normal', 'high', 'urgent'] as const).map((priority) => (
            <SelectItem key={priority} value={priority}>
              {s.priorities[priority]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (write.field === 'deadline') {
    return (
      <Input
        type="date"
        className="h-8 w-44"
        aria-label={s.systemFields.deadline}
        disabled={readOnly}
        value={typeof value === 'string' ? value.slice(0, 10) : ''}
        onChange={(event) =>
          onChange(
            event.target.value ? new Date(`${event.target.value}T18:00:00`).toISOString() : null,
          )
        }
      />
    );
  }
  if (write.field === 'endDate') {
    return (
      <Input
        type="date"
        className="h-8 w-44"
        aria-label={s.systemFields.endDate}
        disabled={readOnly}
        value={typeof value === 'string' ? value.slice(0, 10) : ''}
        onChange={(event) => onChange(event.target.value || null)}
      />
    );
  }
  if (write.field === 'resolution') {
    return (
      <Input
        className="h-8"
        aria-label={s.systemFields.resolution}
        disabled={readOnly}
        maxLength={5000}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value || null)}
      />
    );
  }
  if (!definition) return null;
  return (
    <CustomFieldEditor
      definition={definition}
      value={value ?? undefined}
      refs={[]}
      disabled={readOnly}
      variant="form"
      onCommit={(next: CustomFieldValue | null) => onChange(next ?? null)}
    />
  );
}
