import { Check, ChevronDown, FolderTree } from 'lucide-react';
import { useState } from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';

const ROW =
  'flex w-full items-center gap-2 rounded-md py-1 pr-1.5 text-left text-sm text-secondary-foreground hover:bg-accent/60';

/**
 * Подразделение в шапке графика (#1097) — кнопка сразу справа от «Создать»,
 * как «Портфели» в журнале проектов: вся компания на графике сразу — это
 * сотни строк, поэтому отдел выбирают один раз и работают в нём. Кнопка
 * называет выбранный отдел (длинное имя обрезается с подсказкой), список
 * повторяет дерево отступами. Значение — тот же фильтр `department`, что и в
 * панели фильтра: два места не расходятся.
 */
export function AbsencesDepartmentMenu({
  departments,
  value,
  onChange,
}: {
  departments: readonly DepartmentOption[];
  value: string | null;
  onChange: (departmentId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const visible = departments.filter((item) => item.isActive !== false || item.id === value);
  const selected = value ? (visible.find((item) => item.id === value) ?? null) : null;
  const label = selected?.name ?? ui.absences.allDepartments;
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          aria-label={`${ui.absences.departmentMenu}: ${label}`}
          title={label}
          className="max-w-52 shrink-0 justify-start"
        >
          <FolderTree data-icon="inline-start" />
          <span className="hidden min-w-0 truncate @min-[52rem]:inline">{label}</span>
          <ChevronDown className="size-3.5 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-0 max-w-[calc(100vw-1rem)] p-1"
      >
        <button
          type="button"
          aria-current={selected === null ? 'true' : undefined}
          onClick={() => pick(null)}
          className={cn(ROW, 'pl-2 font-medium text-foreground')}
        >
          <span className="min-w-0 flex-1 truncate">{ui.absences.allDepartments}</span>
          {selected === null ? <Check className="size-3.5 shrink-0 text-port" /> : null}
        </button>
        <div className="max-h-80 overflow-y-auto">
          {visible.map((department) => (
            <button
              key={department.id}
              type="button"
              aria-current={value === department.id ? 'true' : undefined}
              onClick={() => pick(department.id)}
              style={{ paddingLeft: `${8 + department.depth * 12}px` }}
              className={cn(ROW, value === department.id && 'text-port')}
            >
              <span className="min-w-0 flex-1 truncate">{department.name}</span>
              {value === department.id ? <Check className="size-3.5 shrink-0" /> : null}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
