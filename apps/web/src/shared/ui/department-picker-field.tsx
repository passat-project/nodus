import { useMemo, useState } from 'react';
import { Building2, Check, ChevronDown } from 'lucide-react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { flattenDepartments, useDepartmentTreeManagement } from '../api/departments-list.js';
import { EntityPickerOption, EntityPickerPopover } from './entity-picker-popover.js';

/**
 * Компактный пикер подразделения оргструктуры на базе `EntityPickerPopover` (#38 п.13).
 * Используется в диалоге настройки роли типа проекта и в инспекторе карточки схемы.
 */
export function DepartmentPickerField({
  value,
  placeholder,
  ariaLabel,
  disabled = false,
  onChange,
}: {
  value: string | null;
  placeholder: string;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (departmentId: string) => void;
}) {
  const deptQuery = useDepartmentTreeManagement();
  const departments = useMemo(() => flattenDepartments(deptQuery.data ?? []), [deptQuery.data]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const activeDepts = useMemo(() => departments.filter((d) => d.isActive), [departments]);
  const selected = useMemo(
    () => departments.find((d) => d.id === value) ?? null,
    [departments, value],
  );
  const filtered = useMemo(
    () =>
      filterWithLayoutFallback(activeDepts, query, (d, needle) =>
        d.name.toLowerCase().includes(needle),
      ),
    [activeDepts, query],
  );

  const trigger = (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-input bg-transparent pr-2 pl-2.5 text-left text-sm transition-colors outline-none',
        'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 disabled:cursor-default disabled:opacity-50',
      )}
    >
      <Building2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <span className={cn('min-w-0 flex-1 truncate', !selected && 'text-muted-foreground')}>
        {selected ? selected.name : placeholder}
      </span>
      <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );

  if (disabled) return trigger;

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      trigger={trigger}
      triggerAriaLabel={ariaLabel}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.search}
      isLoading={deptQuery.isPending && departments.length === 0}
      isError={deptQuery.isError && departments.length === 0}
      onRetry={() => void deptQuery.refetch()}
      isEmpty={filtered.length === 0}
      emptyText={ui.common.empty}
    >
      {filtered.map((dept) => (
        <EntityPickerOption
          key={dept.id}
          selected={dept.id === value}
          onSelect={() => {
            onChange(dept.id);
            setOpen(false);
            setQuery('');
          }}
        >
          <span
            className="min-w-0 flex-1 truncate"
            style={{ paddingLeft: `${dept.depth * 12}px` }}
            title={dept.name}
          >
            {dept.name}
          </span>
          {dept.id === value ? (
            <Check className="size-4 shrink-0 text-primary" strokeWidth={2} aria-hidden />
          ) : null}
        </EntityPickerOption>
      ))}
    </EntityPickerPopover>
  );
}
