import { FolderOpen, Plus, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { filterWithLayoutFallback, Permission, ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useProjectsList } from '../api/projects-list.js';
import { useAuthStore } from '../auth-store.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { MobileOptionPicker } from './mobile-option-picker.js';
import { openProjectCreate } from '../projects/project-create-store.js';
import {
  EntityPickerOption,
  EntityPickerPopover,
  type EntityPickerWidth,
} from './entity-picker-popover.js';
import { ProjectIdentityIcon } from './project-identity-icon.js';

/**
 * Выбор проекта (модель Битрикс24): поиск по коду/названию, длинные названия
 * не обрезаются жёсткой шириной окна — в форме список строго по полю, в
 * карточке — единый инлайн-стандарт 22rem (#1195). Внизу — «Создать проект»
 * (единое окно модуля, вердикт владельца 15.09.2026).
 */
export function ProjectPicker({
  value,
  onChange,
  ariaLabel,
  children,
  width = 'field',
  excludedProjectTypeIds,
}: {
  /** id выбранного проекта; undefined — «Без проекта». */
  value: string | undefined;
  onChange: (projectId: string | undefined) => void;
  ariaLabel: string;
  /** Свой триггер (поле карточки — значение строкой вместо полноширинного
   *  поля формы; сброс тогда — забота хозяина). */
  children?: ReactNode;
  /** Ширина списка: поле формы — по триггеру, инлайн-чип — 22rem (#1195). */
  width?: EntityPickerWidth;
  /** Типы проектов, исключённые настройкой «Где создаётся» (#665, #1390): их
   *  проекты скрываются из списка выбора (уже выбранный `value` в шапке сохраняется). */
  excludedProjectTypeIds?: readonly string[];
}) {
  const { data, isPending, isError, refetch } = useProjectsList();
  // Кнопка «Создать проект» в пикере доступна только пользователям с правом `project.create` (I8, #1920).
  const canCreateProject = useAuthStore(
    (state) => state.user?.permissions.includes(Permission.PROJECT_CREATE) ?? false,
  );
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Сброс запроса при закрытии — во время рендера (канон React, аудит #45).
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) setQuery('');
  }

  const items = useMemo(() => data?.items ?? [], [data]);
  const selectable = useMemo(() => {
    if (!excludedProjectTypeIds || excludedProjectTypeIds.length === 0) return items;
    const excluded = new Set(excludedProjectTypeIds);
    return items.filter((project) => !project.type?.id || !excluded.has(project.type.id));
  }, [items, excludedProjectTypeIds]);
  const selected = items.find((p) => p.id === value);
  const q = query.trim();
  const filtered = q
    ? filterWithLayoutFallback(
        selectable,
        q,
        (p, needle) =>
          p.name.toLowerCase().includes(needle) || (p.code ?? '').toLowerCase().includes(needle),
      )
    : selectable;

  function choose(projectId: string | undefined) {
    onChange(projectId);
    setOpen(false);
  }

  if (mobile)
    return (
      <MobileOptionPicker
        label={ariaLabel}
        value={value}
        placeholder={ui.tasks.noProject}
        choose={onChange}
        options={selectable.map((p) => ({
          id: p.id,
          label: p.code ? `${p.code} — ${p.name}` : p.name,
          icon: <ProjectIdentityIcon color={p.color} className="size-7 shrink-0" />,
        }))}
        extra={
          canCreateProject
            ? { label: ui.projects.createProject, run: openProjectCreate }
            : undefined
        }
      >
        {children}
      </MobileOptionPicker>
    );
  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={setOpen}
      width={width}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.searchPlaceholder}
      isLoading={isPending && items.length === 0}
      isError={isError && items.length === 0}
      onRetry={() => void refetch()}
      isEmpty={filtered.length === 0}
      emptyText={ui.filters.notFound}
      trigger={
        children ?? (
          <button
            type="button"
            aria-label={ariaLabel}
            className="flex h-8 w-full items-center gap-2 rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors hover:bg-accent/40 dark:bg-input/30"
          >
            {selected ? (
              <ProjectIdentityIcon color={selected.color} className="size-4 shrink-0" />
            ) : (
              <FolderOpen
                className="size-[0.8rem] shrink-0 text-muted-foreground"
                strokeWidth={1.75}
              />
            )}
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-left',
                !selected && 'text-muted-foreground',
              )}
              title={
                selected
                  ? selected.code
                    ? `${selected.code} — ${selected.name}`
                    : selected.name
                  : undefined
              }
            >
              {selected
                ? selected.code
                  ? `${selected.code} — ${selected.name}`
                  : selected.name
                : ui.tasks.noProject}
            </span>
            {selected ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label={ui.filters.reset}
                onClick={(e) => {
                  e.stopPropagation();
                  choose(undefined);
                }}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-[0.6rem]" strokeWidth={1.75} />
              </span>
            ) : null}
          </button>
        )
      }
      footer={
        // «Создать проект» — единое окно модуля (вердикт владельца 15.09.2026):
        // открывается из любого пикера, но только при праве `project.create` (I8).
        canCreateProject ? (
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              openProjectCreate();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
          >
            <Plus className="size-4" strokeWidth={1.75} />
            {ui.projects.createProject}
          </button>
        ) : undefined
      }
    >
      {filtered.map((project) => (
        <EntityPickerOption
          key={project.id}
          selected={project.id === value}
          onSelect={() => choose(project.id)}
        >
          <ProjectIdentityIcon color={project.color} className="size-[1.2rem] shrink-0" />
          <span
            className="min-w-0 flex-1 truncate"
            title={project.code ? `${project.code} — ${project.name}` : project.name}
          >
            {project.code ? (
              <span className="font-mono text-label-sm text-muted-foreground">{project.code}</span>
            ) : null}{' '}
            {project.name}
          </span>
        </EntityPickerOption>
      ))}
    </EntityPickerPopover>
  );
}
