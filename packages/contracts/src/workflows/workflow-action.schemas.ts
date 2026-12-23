import { z } from 'zod';

import { stepInputDescriptorSchema } from './task-template.schemas.js';

import { customFieldValueSchema } from '../custom-fields/custom-field-values.js';
import { transitionFormDraftSchema, transitionFormSchema } from './transition-form.schemas.js';
import {
  transitionBlockReasonSchema,
  workflowTransitionRulesDraftSchema,
  workflowTransitionRulesSchema,
  workflowValidatorDtoSchema,
} from './workflow.schemas.js';
import {
  docIdSchema,
  transitionDisplaySchema,
  workflowTransitionIntentSchema,
} from './workflow-primitives.schemas.js';

/**
 * Действие — кнопка маршрута БЕЗ смены статуса (#633, ADR-0037 п.5):
 * открывает окно и/или выполняет шаги, пишет запись в журнал, но оставляет
 * статус прежним. Поэтому это не «переход в себя»: self_loop к действию не
 * относится, а «время в статусах» не разрывается.
 *
 * Живёт в документе маршрута рядом со стадиями/переходами и публикуется
 * версией (ADR-0021). Стоит у конкретного статуса или у «любого»
 * (`stageId: null`). Вынесено отдельным файлом: схема документа и так на
 * пределе размера (I5).
 */
export const workflowDraftActionSchema = z.object({
  id: docIdSchema,
  code: z.string().min(1).nullable(),
  name: z.string().max(40),
  /** null — «в любом статусе». */
  stageId: docIdSchema.nullable(),
  display: transitionDisplaySchema,
  /** Смысл кнопки-действия (#438/#633): `service` (умолчание для действий
   *  без смены статуса — нажимать не обязательно, например «+ Поручение») или
   *  `action` («ждёт нажатия» — ставит задачу в «Мои действия»). */
  intent: workflowTransitionIntentSchema.optional(),
  sortOrder: z.number().int().min(0).max(2_147_483_647),
  /** Кто видит и кто может нажать, проверки и шаги (#634): черновиковая схема
   *  допускает пустой заголовок проверок до публикации. */
  rules: workflowTransitionRulesDraftSchema,
  /** Окно при нажатии (конструктор форм #496), публикуется вместе с действием. */
  form: transitionFormDraftSchema.default({ enabled: false, sections: [] }),
});
export type WorkflowDraftAction = z.infer<typeof workflowDraftActionSchema>;

/**
 * Разделы окна, смысл которых определён без смены статуса (#633, аудит В5).
 * `registration` выдаёт номер при переходе — без перехода это номер «в никуда»;
 * `result`/`result_files`/`result_messages` создают ревизию итога прямо в
 * статусе, после чего гейт `result_present` следующего перехода проходит сам,
 * без работы по задаче. Поэтому действию доступны только эти три раздела.
 */
export const ACTION_FORM_SECTION_KINDS = [
  'fields',
  'time',
  'comment',
  'project_composition',
  'folder_tree_preview',
  'starter_works',
  'page_break',
] as const;
export type ActionFormSectionKind = (typeof ACTION_FORM_SECTION_KINDS)[number];

export function isActionFormSectionKind(kind: string): kind is ActionFormSectionKind {
  return (ACTION_FORM_SECTION_KINDS as readonly string[]).includes(kind);
}

/** Граница публикации: имя обязательно, правила и окно — строгие; смысл при отсутствии трактуется как `service`. */
export const workflowDocActionSchema = workflowDraftActionSchema.extend({
  name: z.string().trim().min(1).max(40),
  intent: workflowTransitionIntentSchema.optional(),
  rules: workflowTransitionRulesSchema,
  form: transitionFormSchema.default({ enabled: false, sections: [] }),
});
export type WorkflowDocAction = z.infer<typeof workflowDocActionSchema>;

/** Действие в панели процесса карточки (#633): что показать нажавшему.
 *  Условия «кто видит» и шаги на клиент не уходят — сервер уже отфильтровал
 *  по видимости. */
export const workflowActionSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  display: transitionDisplaySchema,
  /** Смысл действия (#438/#633): `action` (ждёт нажатия) или `service`. */
  intent: workflowTransitionIntentSchema.optional(),
  /** Окно при нажатии: null — окно выключено (действие — просто запись). */
  form: transitionFormSchema.nullable(),
  /** Префилл формульных слотов окна (#632, Р12): сервер посчитал значения
   *  при открытии — тот же контракт, что у кнопки-перехода. */
  formPrefill: z.record(z.string(), customFieldValueSchema).optional(),
  /** Окно дозаполнения шагов создания задач (#436); пусто — спрашивать нечего. */
  stepInputs: z.array(stepInputDescriptorSchema).optional(),
  /** Непройденные гейты (#740): действие видно, но помечено причиной —
   *  как заблокированная кнопка перехода. */
  blockedBy: z.array(transitionBlockReasonSchema),
  /** Можно ли актору обойти непройденные гейты действия с причиной (#1440). */
  canOverride: z.boolean().optional(),
  /** Гейты действия — для живого списка условий в окне (как у перехода);
   *  настройка обхода не уходит клиенту — см. workflowValidatorDtoSchema. */
  validators: z.array(workflowValidatorDtoSchema),
});
export type WorkflowAction = z.infer<typeof workflowActionSchema>;
