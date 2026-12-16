import { useState } from 'react';
import { ui } from '@nodus/contracts';

import { projectsAvailable } from '../../api/projects-available.js';
import { useProjectsList } from '../../api/projects-list.js';
import { EntityPickerOption, EntityPickerPopover } from '../../ui/entity-picker-popover.js';
import { ProjectIdentityIcon } from '../../ui/project-identity-icon.js';
import { CustomFieldValueView, refsById } from '../value-view.js';
import { EditorTrigger, type EditorProps } from './editor-kit.js';

/**
 * Проект: выбор из справочника проектов. До модуля проектов (#52) тип в вебе
 * недоступен — плитка в «Новом поле» приглушена, существующее значение
 * показывается именем из ссылок (Р11); в моках проекты есть.
 */
export function ProjectEditor(props: EditorProps) {
  const available = projectsAvailable();
  const { data } = useProjectsList({ enabled: available });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const allowedTypeIds = props.definition.settings?.projectTypeIds;
  const allProjects = data?.items ?? [];
  // Ограничение доступных типов проектов из настроек атрибута (#1616); пустой список = все типы.
  const projects =
    allowedTypeIds && allowedTypeIds.length > 0
      ? allProjects.filter(
          (project) => project.type != null && allowedTypeIds.includes(project.type.id),
        )
      : allProjects;
  // Фолбэк ссылки из уже загруженного справочника проектов (#1616): если родительская форма
  // (окно создания, конструктор условий, пресеты) передала `refs={[]}`, выбранный проект всё равно
  // отображается своим названием, а не заглушкой «Запись недоступна».
  const refsMap = new Map(refsById(props.refs));
  if (typeof props.value === 'string' && !refsMap.has(props.value)) {
    const selected = allProjects.find((project) => project.id === props.value);
    if (selected) {
      refsMap.set(selected.id, {
        kind: 'project',
        id: selected.id,
        name: selected.name,
        avatarUrl: null,
        archived: false,
      });
    }
  }
  const q = query.trim().toLowerCase();
  const visible = q
    ? projects.filter(
        (project) =>
          project.name.toLowerCase().includes(q) || (project.code ?? '').toLowerCase().includes(q),
      )
    : projects;

  if (!available) {
    return (
      <EditorTrigger variant={props.variant} disabled ariaLabel={props.definition.name}>
        <span className="text-muted-foreground">{ui.customFields.typeUnavailable.project}</span>
      </EditorTrigger>
    );
  }

  return (
    <EntityPickerPopover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      width={props.variant === 'inline' ? 'inline' : 'field'}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={ui.common.searchPlaceholder}
      isEmpty={visible.length === 0}
      emptyText={ui.filters.notFound}
      trigger={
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
      }
    >
      {visible.map((project) => {
        const on = props.value === project.id;
        return (
          <EntityPickerOption
            key={project.id}
            selected={on}
            onSelect={() => {
              props.onCommit(project.id, [
                {
                  kind: 'project',
                  id: project.id,
                  name: project.name,
                  avatarUrl: null,
                  archived: false,
                },
              ]);
              setOpen(false);
              setQuery('');
            }}
          >
            <ProjectIdentityIcon color={project.color} className="size-[0.8rem] shrink-0" />
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            {project.code ? (
              <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                {project.code}
              </span>
            ) : null}
          </EntityPickerOption>
        );
      })}
    </EntityPickerPopover>
  );
}
