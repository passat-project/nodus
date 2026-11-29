import { useState } from 'react';
import type {
  CustomFieldDefinition,
  FormulaNode,
  ProcessType,
  TaskTemplate,
  TaskTemplateAssignee,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';
import { Archive, ArchiveRestore, FileStack, Plus } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../shared/custom-fields/formula/type-formula-control.js';
import { PanelAction, PanelField } from '../../../../shared/ui/panel/panel-kit.js';
import {
  useArchiveTaskTemplate,
  useCreateTaskTemplate,
  useTaskTemplates,
  useUpdateTaskTemplate,
} from '../../api/task-templates-api.js';
import { StepPeopleEditor } from '../editor/panel/step-people-editor.js';
import { StepWritesEditor } from '../editor/panel/step-writes-editor.js';

const t = () => ui.automation.templates;

/** Название по умолчанию у нового шаблона: само имя типа (формула-текст). */
function literalTitle(text: string): FormulaNode {
  return { kind: 'literal', value: text } as unknown as FormulaNode;
}

/**
 * Раздел «Шаблоны» окна настроек типа задачи (#436): слева — список
 * шаблонов типа, справа — выбранный шаблон (название, название задачи
 * формулой, поля, исполнитель, срок). Сохраняется сразу, как остальные
 * разделы окна; удаление — архив (на шаблон ссылаются кнопки).
 */
export function ProcessTypeTemplatesSection({ type }: { type: ProcessType }) {
  const { data: templates = [] } = useTaskTemplates(type.id, 'include');
  const create = useCreateTaskTemplate(type.id);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = templates.find((template) => template.id === selectedId) ?? templates[0];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-[13px] break-words text-muted-foreground">{t().lead}</p>
      <div className="grid min-w-0 grid-cols-[220px_minmax(0,1fr)] gap-4">
        <nav aria-label={t().section} className="flex min-w-0 flex-col gap-1">
          {templates.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">{t().empty}</p>
          ) : null}
          {templates.map((template) => (
            <button
              key={template.id}
              type="button"
              aria-current={template.id === selected?.id || undefined}
              className={cn(
                'flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-2 text-left text-sm outline-none',
                'hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring/40',
                template.id === selected?.id && 'bg-muted font-medium',
                template.archivedAt !== null && 'text-muted-foreground',
              )}
              onClick={() => setSelectedId(template.id)}
            >
              <FileStack className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{template.name}</span>
              {template.archivedAt !== null ? (
                <span className="ml-auto shrink-0 text-xs">{t().archived}</span>
              ) : null}
            </button>
          ))}
          <PanelAction
            icon={Plus}
            disabled={create.isPending}
            onClick={() =>
              create.mutate(
                {
                  name: t().newName,
                  title: literalTitle(type.name),
                  fields: [],
                  assignee: null,
                  deadline: null,
                },
                { onSuccess: (created) => setSelectedId(created.id) },
              )
            }
          >
            {t().add}
          </PanelAction>
        </nav>
        {selected ? <TemplateEditor key={selected.id} template={selected} /> : null}
      </div>
    </div>
  );
}

function TemplateEditor({ template }: { template: TaskTemplate }) {
  const update = useUpdateTaskTemplate();
  const archive = useArchiveTaskTemplate();
  const definitions = (useCustomFieldDefinitions('task').data ?? []) as CustomFieldDefinition[];
  const [name, setName] = useState(template.name);
  const readOnly = template.archivedAt !== null;
  const patch = (body: Partial<Omit<TaskTemplate, 'id' | 'typeId' | 'sortOrder' | 'archivedAt'>>) =>
    update.mutate({ id: template.id, body });
  const assigneeKind = template.assignee?.kind ?? 'none';

  return (
    <section
      aria-label={template.name}
      className="flex min-w-0 flex-col gap-4 rounded-xl bg-muted/40 p-4"
    >
      <PanelField label={t().name}>
        <Input
          value={name}
          disabled={readOnly}
          maxLength={80}
          className="h-8"
          onChange={(event) => setName(event.target.value)}
          onBlur={() =>
            name.trim() && name.trim() !== template.name && patch({ name: name.trim() })
          }
        />
      </PanelField>
      <PanelField label={t().title} hint={t().titleHint}>
        <TypeFormulaControl
          hostKind="task"
          targetType="text"
          label={t().title}
          ownDefinitions={definitions}
          value={template.title}
          readOnly={readOnly}
          allowRelated
          removable={false}
          onChange={(title) => title && patch({ title })}
        />
      </PanelField>
      <PanelField label={t().fields}>
        <StepWritesEditor
          writes={template.fields}
          category="task"
          readOnly={readOnly}
          allowPriority
          onChange={(fields) => patch({ fields })}
        />
      </PanelField>
      <PanelField label={t().assignee}>
        <div className="flex min-w-0 flex-col gap-2">
          <Select
            value={assigneeKind}
            disabled={readOnly}
            onValueChange={(kind) =>
              patch({ assignee: assigneeOf(kind as TaskTemplateAssignee['kind'] | 'none') })
            }
          >
            <SelectTrigger className="w-64 min-w-0" aria-label={t().assignee}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {(['none', 'people', 'window', 'picked'] as const).map((kind) => (
                <SelectItem key={kind} value={kind}>
                  {t().assigneeKinds[kind]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {template.assignee?.kind === 'people' ? (
            <StepPeopleEditor
              value={template.assignee.people}
              readOnly={readOnly}
              ariaLabel={t().assignee}
              onChange={(people) => people && patch({ assignee: { kind: 'people', people } })}
            />
          ) : null}
        </div>
      </PanelField>
      <PanelField label={t().deadline}>
        <TypeFormulaControl
          hostKind="task"
          targetType="datetime"
          label={t().deadline}
          ownDefinitions={definitions}
          value={template.deadline?.kind === 'formula' ? template.deadline.formula : null}
          readOnly={readOnly}
          allowRelated
          onChange={(formula) => patch({ deadline: formula ? { kind: 'formula', formula } : null })}
        />
      </PanelField>
      <div className="flex justify-end">
        <PanelAction
          icon={readOnly ? ArchiveRestore : Archive}
          disabled={archive.isPending}
          onClick={() => archive.mutate({ id: template.id, archived: !readOnly })}
        >
          {readOnly ? t().restore : t().archive}
        </PanelAction>
      </div>
    </section>
  );
}

function assigneeOf(kind: TaskTemplateAssignee['kind'] | 'none'): TaskTemplateAssignee | null {
  switch (kind) {
    case 'none':
      return null;
    case 'people':
      return { kind, people: { kind: 'record', role: 'assignee' } };
    case 'window':
    case 'picked':
      return { kind };
  }
}
