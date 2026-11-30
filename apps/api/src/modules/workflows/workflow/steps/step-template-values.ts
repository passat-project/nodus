import type { StepFieldWrite, TaskPriority, TaskTemplate } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { StepFieldValues } from '../../../../core/ports/workflow-step-target.port.js';
import type { ConditionHost } from '../../../custom-fields/ports/condition-records.port.js';
import type { StepRunner } from './step-runner.service.js';

/** Что нужно расчёту значений шаблона (#436): формула названия и описания и
 *  поля шаблона, посчитанные по записи-источнику. */
export interface TemplateValuesSource {
  text(formula: TaskTemplate['title']): Promise<string>;
  fields(writes: readonly StepFieldWrite[]): Promise<StepFieldValues>;
}

/** Значения шаблона по записи-источнику: то, что шаг создаёт без окна. */
export interface StepTemplateValues {
  title: string;
  /** Описание задачи (#463): текст формулы, обрезанный до потолка описания
   *  задачи (`description` в `POST /tasks`); пусто — описания нет. */
  description: string | null;
  deadline: string | null;
  priority?: TaskPriority;
  customFields: Record<string, unknown>;
}

/** Потолок описания задачи — тот же, что у `POST /tasks` (5000). */
const DESCRIPTION_LIMIT = 5000;

/**
 * Значения шаблона по записи-источнику (#436) — ОДИН расчёт на нажатии и в
 * окне кнопки (#463): название-формула, описание-формула, срок и поля шаблона
 * считаются тем же кодом, поэтому предзаполнение формы в окне не разъезжается
 * с созданием.
 */
export async function templateValuesOf(
  source: TemplateValuesSource,
  template: TaskTemplate,
): Promise<StepTemplateValues> {
  const title = await source.text(template.title);
  const description = template.description ? await source.text(template.description) : '';
  const values = await source.fields(
    template.deadline
      ? [...template.fields, { field: 'deadline', value: template.deadline }]
      : template.fields,
  );
  return {
    title,
    description: description.slice(0, DESCRIPTION_LIMIT) || null,
    deadline: values.deadline ?? null,
    ...(values.priority ? { priority: values.priority } : {}),
    customFields: values.customFields ?? {},
  };
}

/** Те же значения от исполнителя шагов: окно кнопки (#463) показывает их
 *  предзаполнением формы создания — расчёт один с нажатием. */
export function runnerTemplateValues(
  runner: Pick<StepRunner, 'text' | 'values'>,
  tx: TransactionClient,
  host: ConditionHost,
  actor: WorkflowActor,
  template: TaskTemplate,
  path: string,
): Promise<StepTemplateValues> {
  return templateValuesOf(
    {
      text: (formula) =>
        runner.text(
          tx,
          { kind: 'formula', formula },
          path,
          'create_tasks',
          { host, actor },
          DESCRIPTION_LIMIT,
        ),
      fields: (writes) => runner.values(tx, writes, path, 'create_tasks', { host, actor }),
    },
    template,
  );
}
