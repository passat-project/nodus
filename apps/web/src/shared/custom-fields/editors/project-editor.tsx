import { Check } from 'lucide-react';
import { useState } from 'react';
import type { CustomFieldRef, ProjectListItem } from '@nodus/contracts';
import { filterWithLayoutFallback, isMultipleCustomField, ui } from '@nodus/contracts';

import { projectsAvailable } from '../../api/projects-available.js';
import { useProjectsList } from '../../api/projects-list.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { ProjectIdentityIcon } from '../../ui/project-identity-icon.js';
import { useSanitizedFilterTree } from '../filter-tree-sanitize.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';
import { MultiEditorTrigger } from './multi-editor-trigger.js';
import {
  MultiCheckBox,
  MultiPickerFooter,
  SinglePickerClearFooter,
  selectedIdsOf,
  type MultiPickerTab,
} from './multi-picker-sections.js';

/** Преобразует элемент списка проектов в `CustomFieldRef` с шифром. */
function projectRefOf(project: ProjectListItem): CustomFieldRef {
  return {
    kind: 'project',
    id: project.id,
    name: project.name,
    avatarUrl: null,
    archived: project.archivedAt !== null,
    hint: project.code ?? null,
  };
}

/**
 * Проект (одиночный и множественный `#1748` + встроенный `filterTree` `#1749`):
 * список на вкладке «Все» остаётся на месте (клик ставит/снимает галочку без
 * скачков и без дублирования), а вкладка «Выбрано» показывает все выбранные
 * проекты, включая сохранённые архивные.
 */
export function ProjectEditor(props: EditorProps) {
  const available = projectsAvailable();
  const multiple = isMultipleCustomField(props.definition);
  const filterTree = useSanitizedFilterTree(props.definition.settings?.filterTree ?? null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<MultiPickerTab>('all');

  const ids = selectedIdsOf(props.value);
  const existingRefs = refsById(props.refs);
  // Запрашиваем список проектов лениво при открытии поповера или если нужно догидрировать выбранный ID.
  const hasUnresolvedRefs = ids.some((id) => !existingRefs.has(id));
  const { data, isError, refetch } = useProjectsList({
    enabled: available && (open || hasUnresolvedRefs),
    filterTree,
  });

  const projects = data?.items ?? [];
  const selected = new Set(ids);
  const effectiveTab: MultiPickerTab =
    multiple && tab === 'selected' && ids.length > 0 ? 'selected' : 'all';

  const refsMap = new Map(existingRefs);
  for (const project of projects) {
    if (selected.has(project.id) && !refsMap.has(project.id)) {
      refsMap.set(project.id, projectRefOf(project));
    }
  }

  const projectById = new Map(projects.map((p) => [p.id, p]));
  // Фильтрация списка проектов и выбранных элементов с fallback по раскладке.
  const visible = filterWithLayoutFallback(
    projects,
    query,
    (project, q) =>
      project.name.toLowerCase().includes(q) || (project.code ?? '').toLowerCase().includes(q),
  );
  const filteredSelectedIds = filterWithLayoutFallback(ids, query, (id, q) => {
    const live = projectById.get(id);
    const ref = refsMap.get(id);
    const name = (live?.name ?? ref?.name ?? ui.customFields.block.unavailable).toLowerCase();
    const code = (live?.code ?? ref?.hint ?? '').toLowerCase();
    return name.includes(q) || code.includes(q);
  });

  function toggle(projectId: string, project?: ProjectListItem) {
    if (multiple) {
      const next = selected.has(projectId)
        ? ids.filter((entry) => entry !== projectId)
        : [...ids, projectId];
      const ref = project ? [projectRefOf(project)] : undefined;
      props.onCommit(next.length > 0 ? next : null, ref);
      return;
    }
    if (props.value !== projectId && project) {
      props.onCommit(projectId, [projectRefOf(project)]);
    }
    setOpen(false);
    setQuery('');
  }

  if (!available) {
    return (
      <EditorTrigger variant={props.variant} disabled ariaLabel={props.definition.name}>
        <span className="text-muted-foreground">{ui.customFields.typeUnavailable.project}</span>
      </EditorTrigger>
    );
  }

  const renderProjectOption = (project: ProjectListItem) => {
    const on = selected.has(project.id);
    return (
      <EntityPickerOption
        key={project.id}
        selected={on}
        onSelect={() => toggle(project.id, project)}
      >
        {multiple ? <MultiCheckBox checked={on} /> : null}
        <ProjectIdentityIcon color={project.color} className="size-[0.8rem] shrink-0" />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        {project.code ? (
          <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
            {project.code}
          </span>
        ) : null}
        {!multiple && on ? <Check className="size-[0.8rem] shrink-0" strokeWidth={1.75} /> : null}
      </EntityPickerOption>
    );
  };

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery('');
          setTab('all');
        }
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.searchPlaceholder}
      isError={effectiveTab === 'all' && isError}
      onRetry={() => void refetch()}
      isEmpty={
        effectiveTab === 'selected' ? filteredSelectedIds.length === 0 : visible.length === 0
      }
      emptyText={ui.filters.notFound}
      footer={
        multiple ? (
          <MultiPickerFooter
            count={ids.length}
            tab={effectiveTab}
            onTabChange={setTab}
            onClear={() => {
              props.onCommit(null, []);
              setTab('all');
            }}
            onDone={() => {
              setOpen(false);
              setQuery('');
              setTab('all');
            }}
          />
        ) : !props.disabled && ids.length > 0 ? (
          <SinglePickerClearFooter
            onClear={() => {
              props.onCommit(null, []);
              setOpen(false);
              setQuery('');
            }}
          />
        ) : undefined
      }
      trigger={
        multiple ? (
          <MultiEditorTrigger
            definition={props.definition}
            ids={ids}
            refs={refsMap}
            variant={props.variant}
            disabled={props.disabled}
            open={open}
            onOpen={() => {
              setTab('all');
              setOpen((prev) => !prev);
            }}
            onOpenSelected={() => {
              setTab('selected');
              setOpen(true);
            }}
            onRemove={(id) => toggle(id)}
          />
        ) : (
          <EditorTrigger
            variant={props.variant}
            disabled={props.disabled}
            ariaLabel={props.definition.name}
            open={open}
          >
            <CustomFieldValueView
              definition={props.definition}
              value={props.value}
              refs={refsMap}
              interactive={false}
            />
          </EditorTrigger>
        )
      }
    >
      {effectiveTab === 'selected'
        ? filteredSelectedIds.map((id) => {
            const live = projectById.get(id);
            if (live) return renderProjectOption(live);
            const fallback = refsMap.get(id);
            return (
              <EntityPickerOption key={id} selected onSelect={() => toggle(id)}>
                <MultiCheckBox checked />
                <span className="min-w-0 flex-1 truncate opacity-75">
                  {fallback?.name ?? ui.customFields.block.unavailable}
                </span>
                {fallback?.archived ? (
                  <span className="inline-flex h-[18px] shrink-0 items-center rounded bg-muted px-1.5 text-[10px] font-medium text-muted-foreground">
                    <span className="optical-center">{ui.customFields.bind.archived}</span>
                  </span>
                ) : null}
                {fallback?.hint ? (
                  <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                    {fallback.hint}
                  </span>
                ) : null}
              </EntityPickerOption>
            );
          })
        : visible.map(renderProjectOption)}
    </EntityPickerPopover>
  );
}
