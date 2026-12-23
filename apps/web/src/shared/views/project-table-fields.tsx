import { useMemo } from 'react';
import { Lock } from 'lucide-react';
import type { CustomFieldDefinition, ProjectListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { formatDate, formatDateTimeShort } from '../lib/format.js';
import { primaryProjectRole } from '../lib/project-role.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { monoCell, PersonCell } from '../ui/person-cell.js';
import { ProjectIdentityIcon } from '../ui/project-identity-icon.js';
import { attributeColumnFields } from './attribute-fields.js';
import type { DataTableField } from './data-table.js';
import { ProjectPinControl } from './project-pin-control.js';
import {
  ProjectMemberPreview,
  ProjectRoleChip,
  ProjectStatusChip,
  ProjectVisibilityChip,
} from './project-table-cells.js';

export { ProjectRoleChip, ProjectStatusChip, ProjectVisibilityChip };

/**
 * Системные колонки списка проектов (стандарт списков): журнал проектов
 * (`projects.list`) и проекты сотрудника/контрагента в их карточках — реестр
 * один, память колонок раздельная. Новое поле модуля = +1 запись здесь
 * (шестерёнка + ручка ресайза).
 *
 * Дефолт — четыре колонки, которые целиком читаются на ноутбуке (1620 px при
 * масштабе 1.25): название, моя роль, руководитель, статус. «Портфель» скрыт
 * (папки живут вкладкой «Портфели»), «Видимость» — замком у названия
 * секретного проекта; «Шифр», «Участники», «Активность» — в шестерёнке.
 */
const projectSystemFields: DataTableField<ProjectListItem>[] = [
  {
    id: 'code',
    label: ui.projects.fieldCode,
    defaultVisible: false,
    defaultWidth: 88,
    minWidth: 64,
    maxWidth: 160,
    render: (project) =>
      project.code ? (
        <span className="font-mono text-label-sm tabular-nums">{project.code}</span>
      ) : (
        <span className={monoCell}>—</span>
      ),
    sortValue: (project) => project.code,
  },
  {
    id: 'name',
    label: ui.projects.fieldName,
    defaultVisible: true,
    defaultWidth: 270,
    minWidth: 160,
    maxWidth: 640,
    locked: true,
    render: (project) => (
      <>
        <ProjectIdentityIcon color={project.color} />
        <span className="truncate text-sm font-medium" title={project.name}>
          {project.name}
        </span>
        {project.visibility === 'secret' ? (
          <span
            className="flex shrink-0 items-center text-muted-foreground"
            title={ui.projects.visibility.secret}
          >
            <Lock className="size-3.5" aria-hidden />
            <span className="sr-only">{ui.projects.visibility.secret}</span>
          </span>
        ) : null}
      </>
    ),
    sortValue: (project) => project.name,
  },
  {
    id: 'myRole',
    label: ui.projects.filterRole,
    defaultVisible: true,
    defaultWidth: 88,
    minWidth: 104,
    render: (project) => <ProjectRoleChip project={project} />,
    sortValue: (project) => primaryProjectRole(project.myMembership),
  },
  {
    id: 'manager',
    label: ui.projects.manager,
    defaultVisible: true,
    defaultWidth: 152,
    minWidth: 110,
    render: (project) => <PersonCell user={project.manager} />,
    sortValue: (project) => project.manager?.displayName ?? null,
  },
  {
    id: 'assistants',
    label: ui.projects.assistants,
    defaultVisible: false,
    defaultWidth: 132,
    minWidth: 96,
    render: (project) =>
      project.assistants.length === 0 ? (
        <span className={monoCell}>—</span>
      ) : (
        <span className="flex shrink-0 -space-x-1.5">
          {project.assistants.slice(0, 4).map((assistant) => (
            <PersonAvatar
              key={assistant.id}
              name={assistant.displayName}
              avatarUrl={assistant.avatarUrl}
              className="size-6 ring-2 ring-background"
            />
          ))}
        </span>
      ),
    sortValue: (project) => project.assistants.length,
  },
  {
    id: 'portfolio',
    label: ui.projects.filterPortfolio,
    defaultVisible: false,
    defaultWidth: 168,
    minWidth: 120,
    render: (project) =>
      project.portfolio ? (
        <span className="truncate text-sm" title={project.portfolio.name}>
          {project.portfolio.name}
        </span>
      ) : (
        <span className={monoCell}>—</span>
      ),
    sortValue: (project) => project.portfolio?.name ?? null,
  },
  {
    id: 'type',
    label: ui.projects.fieldType,
    defaultVisible: false,
    defaultWidth: 120,
    minWidth: 96,
    render: (project) =>
      project.type ? (
        <span className="truncate text-sm" title={project.type.name}>
          {project.type.name}
        </span>
      ) : (
        <span className={monoCell}>—</span>
      ),
    sortValue: (project) => project.type?.name ?? null,
  },
  {
    id: 'visibility',
    label: ui.projects.fieldVisibility,
    defaultVisible: false,
    defaultWidth: 124,
    minWidth: 104,
    render: (project) => <ProjectVisibilityChip project={project} />,
    sortValue: (project) => project.visibility,
  },
  {
    id: 'status',
    label: ui.projects.fieldStatus,
    defaultVisible: true,
    defaultWidth: 224,
    minWidth: 120,
    render: (project) => <ProjectStatusChip project={project} />,
    sortValue: (project) => project.stage.order,
  },
  {
    id: 'members',
    label: ui.projects.members,
    defaultVisible: false,
    defaultWidth: 168,
    minWidth: 120,
    render: (project) => <ProjectMemberPreview project={project} />,
    sortValue: (project) => project.membersCount,
  },
  {
    id: 'client',
    label: ui.projects.fieldClient,
    defaultVisible: false,
    defaultWidth: 200,
    minWidth: 140,
    render: (project) =>
      project.client ? (
        <span className="truncate text-sm" title={project.client.name}>
          {project.client.name}
        </span>
      ) : (
        <span className={monoCell}>—</span>
      ),
    sortValue: (project) => project.client?.name ?? null,
  },
  {
    id: 'endDate',
    label: ui.projects.endDate,
    defaultVisible: false,
    defaultWidth: 132,
    minWidth: 108,
    render: (project) =>
      project.endDate ? (
        <span className={monoCell}>{formatDate(project.endDate)}</span>
      ) : (
        <span className={monoCell}>—</span>
      ),
    sortValue: (project) => project.endDate,
  },
  {
    id: 'activityAt',
    label: ui.projects.activity,
    defaultVisible: false,
    defaultWidth: 152,
    minWidth: 128,
    render: (project) => (
      <span className={monoCell}>{formatDateTimeShort(project.activityAt)}</span>
    ),
    sortValue: (project) => project.activityAt,
  },
];

/**
 * ЕДИНЫЙ реестр колонок списка проектов (#632): системные поля модуля плюс
 * атрибуты портала. `definitions` — реестр атрибутов модуля «Проекты»:
 * атрибуты, привязанные к типам проектов, идут колонками после системных,
 * скрыты по умолчанию (включаются шестерёнкой в группе «Атрибуты»),
 * сортировки не имеют (серверная — #435).
 */
export function makeProjectTableFields({
  definitions,
  onTogglePin,
}: {
  definitions?: readonly CustomFieldDefinition[];
  /** Необязательный обработчик клика по скрепке закрепления проекта в строке журнала. */
  onTogglePin?: (project: ProjectListItem) => void;
} = {}): DataTableField<ProjectListItem>[] {
  const systemFields = projectSystemFields.map((field) =>
    field.id === 'name'
      ? {
          ...field,
          render: (project: ProjectListItem) => (
            <>
              <ProjectIdentityIcon color={project.color} />
              <span className="truncate text-sm font-medium" title={project.name}>
                {project.name}
              </span>
              {project.visibility === 'secret' ? (
                <span
                  className="flex shrink-0 items-center text-muted-foreground"
                  title={ui.projects.visibility.secret}
                >
                  <Lock className="size-3.5" aria-hidden />
                  <span className="sr-only">{ui.projects.visibility.secret}</span>
                </span>
              ) : null}
              <ProjectPinControl project={project} onTogglePin={onTogglePin} />
            </>
          ),
        }
      : field,
  );
  return [
    ...systemFields,
    ...attributeColumnFields<ProjectListItem>({ definitions, module: 'project' }),
  ];
}

/** Реестр колонок списка проектов с атрибутами портала (#632, Р9). */
export function useProjectTableFields({
  onTogglePin,
}: {
  onTogglePin?: (project: ProjectListItem) => void;
} = {}): DataTableField<ProjectListItem>[] {
  const { data } = useCustomFieldDefinitions('project');
  return useMemo(
    () => makeProjectTableFields({ definitions: data, onTogglePin }),
    [data, onTogglePin],
  );
}
