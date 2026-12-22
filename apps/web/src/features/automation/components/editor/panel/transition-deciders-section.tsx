import { X } from 'lucide-react';
import type { CustomFieldKey, DeciderSource, WorkflowDraftTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useUsersList } from '../../../../../shared/api/users-list.js';
import { UserDeactivatedBadge } from '../../../../../shared/ui/user-deactivated-badge.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { PanelField } from '../../../../../shared/ui/panel/panel-kit.js';
import { PeoplePicker } from '../../../../../shared/ui/people-picker.js';
import { defaultDeciderSource } from '../../../model/decider-sources.js';
import {
  addDeciderSource,
  deciderSourcesOf,
  removeDeciderSource,
  updateDeciderSource,
} from '../../../model/transition-rules.js';
import { usePatchRules } from './use-patch-rules.js';

type Rules = WorkflowDraftTransition['rules'];

/**
 * Раздел «Кто жмёт» (#433): решающие вне задачи. Один источник = одно
 * условие `decider_in`; несколько — «любой из» (условия OR). Раздел есть и у
 * перехода, и у действия без смены статуса (#633/#634): правила у кнопок
 * общие, правка — через `usePatchRules` (действие правится `patchAction`).
 * Раздел только для задач: у писем источники запрещены публикацией.
 */
export function DecidersSection({
  transition,
  readOnly,
  kind = 'transition',
}: {
  transition: Pick<WorkflowDraftTransition, 'id' | 'rules'>;
  readOnly: boolean;
  kind?: 'transition' | 'action';
}) {
  const patchRules = usePatchRules(transition, kind);
  const definitionsQuery = useCustomFieldDefinitions('task');
  const projectDefinitionsQuery = useCustomFieldDefinitions('project');
  const usersQuery = useUsersList();

  const sources = deciderSourcesOf(transition.rules);
  const userFields = (definitionsQuery.data ?? []).filter(
    (definition) => definition.type === 'user' || definition.type === 'users',
  );
  /** Атрибуты типа «Сотрудник» проекта — кандидаты для источника «Роль типа проекта» (#38). */
  const projectUserFields = (projectDefinitionsQuery.data ?? []).filter(
    (definition) => definition.type === 'user',
  );
  const users = usersQuery.data?.items ?? [];

  const patch = (rules: Rules) => patchRules(rules);

  const add = (kind: DeciderSource['kind']) => {
    const fieldIds = (kind === 'project_type_role' ? projectUserFields : userFields).map(
      (definition) => definition.id,
    );
    const source = defaultDeciderSource(kind, fieldIds);
    if (source) patch(addDeciderSource(transition.rules, source));
  };

  const update = (index: number, source: DeciderSource) =>
    patch(updateDeciderSource(transition.rules, index, source));

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {sources.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{ui.automation.deciders.summaryEmpty}</p>
      ) : null}

      {sources.map((source, index) => (
        <div
          key={`${source.kind}:${index}`}
          className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 p-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium">
              {ui.automation.deciders.sources[source.kind]}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={readOnly}
              aria-label={ui.automation.deciders.removeSource}
              onClick={() => patch(removeDeciderSource(transition.rules, index))}
            >
              <X />
            </Button>
          </div>

          {source.kind === 'manager_of' ? (
            <PanelField label={ui.automation.deciders.sources.manager_of}>
              <Select
                value={source.of}
                disabled={readOnly}
                onValueChange={(value) =>
                  update(index, {
                    kind: 'manager_of',
                    of: value === 'assignee' ? 'assignee' : 'creator',
                  })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="creator">
                    {ui.automation.deciders.managerOf.creator}
                  </SelectItem>
                  <SelectItem value="assignee">
                    {ui.automation.deciders.managerOf.assignee}
                  </SelectItem>
                </SelectContent>
              </Select>
            </PanelField>
          ) : null}

          {source.kind === 'employees' ? (
            <PanelField
              label={ui.automation.deciders.sources.employees}
              hint={source.userIds.length === 0 ? ui.automation.deciders.employeesEmpty : undefined}
            >
              <PeoplePicker
                multiple
                selectedIds={source.userIds}
                ariaLabel={ui.automation.deciders.sources.employees}
                width="inline"
                onToggle={(userId) =>
                  update(index, {
                    kind: 'employees',
                    userIds: source.userIds.includes(userId)
                      ? source.userIds.filter((id) => id !== userId)
                      : [...source.userIds, userId],
                  })
                }
              >
                <Button type="button" variant="outline" size="sm" disabled={readOnly}>
                  {source.userIds.length > 0 ? (
                    <span className="flex flex-wrap items-center gap-1">
                      {source.userIds.map((id, idx) => {
                        const found = users.find((user) => user.id === id);
                        return (
                          <span key={id} className="inline-flex items-center gap-1">
                            {idx > 0 ? ', ' : null}
                            <span>{found?.displayName ?? '…'}</span>
                            <UserDeactivatedBadge status={found?.status} />
                          </span>
                        );
                      })}
                    </span>
                  ) : (
                    ui.automation.deciders.employeesEmpty
                  )}
                </Button>
              </PeoplePicker>
            </PanelField>
          ) : null}

          {source.kind === 'field' ? (
            <PanelField
              label={ui.automation.deciders.sources.field}
              hint={
                userFields.length === 0
                  ? ui.automation.deciders.fieldNotUser
                  : ui.automation.deciders.fieldSelfExcluded
              }
            >
              <Select
                value={source.field}
                disabled={readOnly}
                onValueChange={(value) =>
                  update(index, { kind: 'field', field: value as CustomFieldKey })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={ui.automation.deciders.fieldEmpty} />
                </SelectTrigger>
                <SelectContent>
                  {userFields.map((definition) => (
                    <SelectItem key={definition.id} value={`cf.${definition.id}`}>
                      {definition.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PanelField>
          ) : null}

          {source.kind === 'project_role' ? (
            <PanelField label={ui.automation.deciders.sources.project_role}>
              <Select
                value={source.role}
                disabled={readOnly}
                onValueChange={(value) =>
                  update(index, {
                    kind: 'project_role',
                    role: value as typeof source.role,
                  })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['manager', 'assistant', 'participant', 'observer'] as const).map((role) => (
                    <SelectItem key={role} value={role}>
                      {ui.automation.deciders.projectRole[role]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PanelField>
          ) : null}

          {source.kind === 'project_type_role' ? (
            <PanelField label={ui.automation.deciders.sources.project_type_role}>
              <Select
                value={source.fieldId}
                disabled={readOnly}
                onValueChange={(value) =>
                  update(index, { kind: 'project_type_role', fieldId: value })
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={ui.automation.deciders.fieldEmpty} />
                </SelectTrigger>
                <SelectContent>
                  {projectUserFields.map((definition) => (
                    <SelectItem key={definition.id} value={definition.id}>
                      {definition.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PanelField>
          ) : null}
        </div>
      ))}

      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] text-muted-foreground">
          {ui.automation.deciders.addSource}
        </span>
        <Select
          key={sources.length}
          value={undefined}
          disabled={readOnly}
          onValueChange={(value) => add(value as DeciderSource['kind'])}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder={ui.automation.deciders.addSource} />
          </SelectTrigger>
          <SelectContent>
            {(
              ['manager_of', 'employees', 'field', 'project_role', 'project_type_role'] as const
            ).map((kind) => (
              <SelectItem key={kind} value={kind}>
                {ui.automation.deciders.sources[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <p className="text-xs break-words text-muted-foreground">{ui.automation.deciders.hint}</p>
    </div>
  );
}
