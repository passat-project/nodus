import { ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { X } from 'lucide-react';

import { useDepartmentsList } from '../../../../../shared/api/departments-list.js';

/**
 * «Какие подразделения» шага создания задач (#436): смежники этой работы —
 * в окне кнопки будут только они (не вся оргструктура с корнем и чужими
 * ветками). Порядок списка = порядок галочек в окне.
 */
export function StepDepartmentsPicker({
  ids,
  readOnly,
  onChange,
}: {
  ids: readonly string[];
  readOnly: boolean;
  onChange: (ids: string[]) => void;
}) {
  const t = ui.automation.templates.step;
  const departments = useDepartmentsList().filter((d) => d.isActive);
  const nameOf = (id: string) => departments.find((d) => d.id === id)?.name ?? '…';
  const rest = departments.filter((d) => !ids.includes(d.id));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <ul aria-label={t.pickDepartmentsList} className="flex min-w-0 flex-wrap gap-1.5">
        {ids.map((id) => (
          <li
            key={id}
            className="flex h-7 min-w-0 items-center gap-1 rounded-md bg-muted pr-1 pl-2 text-sm"
          >
            <span className="max-w-48 truncate">{nameOf(id)}</span>
            {readOnly ? null : (
              <button
                type="button"
                aria-label={`${ui.common.remove} ${nameOf(id)}`}
                className="grid size-5 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/40"
                onClick={() => onChange(ids.filter((other) => other !== id))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            )}
          </li>
        ))}
      </ul>
      {readOnly || rest.length === 0 ? null : (
        <Select value="" onValueChange={(id) => onChange([...ids, id])}>
          <SelectTrigger className="h-8 w-60 min-w-0" aria-label={t.pickDepartmentsAdd}>
            <SelectValue placeholder={t.pickDepartmentsAdd} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {rest.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                <span style={{ paddingLeft: `${Math.max(0, d.depth - 1) * 12}px` }}>{d.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <p className="text-xs text-muted-foreground">{t.pickDepartmentsHint}</p>
    </div>
  );
}
