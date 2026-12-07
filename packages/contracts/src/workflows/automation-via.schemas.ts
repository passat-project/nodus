import { z } from 'zod';

/**
 * Запись в истории, сделанная системой за человека (#634/#448/#856): кто нажал
 * и какой кнопкой (или каким правилом). Кладётся в payload события (`via`) — по
 * ней история показывает «сделано шагом кнопки „…“, нажал …», а правила (#448)
 * отличают сделанное автоматикой (защита от каскада).
 *
 * Вынесено в отдельный примитив без зависимостей на доменные схемы проектов и
 * задач, чтобы разорвать циклические импорты между `projects/*` и `workflows/*`.
 */
export const automationViaSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('step'),
    /** Кнопка-хозяин шага. */
    buttonKind: z.enum(['transition', 'action']),
    buttonId: z.uuid(),
    buttonName: z.string(),
    /** Запись, у которой нажали кнопку (#856: задачи, письма, проекты, папки, реестры). */
    sourceKind: z.enum(['task', 'letter', 'project', 'node', 'registry_row']),
    sourceId: z.uuid(),
    /** Нажавший. */
    actorId: z.uuid(),
    /** Запускать шаги кнопки цели (отметка «запускать» перехода). */
    cascade: z.boolean(),
    /** Наследованная глубина цепочки правил (если кнопка цели запущена шагом
     *  правила с `runTargetSteps: true` — не даёт обнулить лимит `RULE_LIMITS.chain`). */
    chain: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    kind: z.literal('rule'),
    ruleId: z.uuid(),
    ruleName: z.string(),
    /** Запись-хозяин правила: задача/письмо/проект (#856), папка дерева проекта
     *  (`node_created`/`node_field_changed`, #448/#38) или строка реестра (#636). */
    sourceKind: z.enum(['task', 'letter', 'project', 'node', 'registry_row']),
    sourceId: z.uuid(),
    /** Запускать шаги кнопки цели — как у шага кнопки. */
    cascade: z.boolean(),
    /** Сколько правил подряд привело к изменению: 1 — сработало первое.
     *  Цепочка длиннее `RULE_LIMITS.chain` останавливается (журнал —
     *  `chain`), иначе правила запускали бы друг друга без конца. */
    chain: z.number().int().min(1).max(10).default(1),
  }),
]);
export type AutomationVia = z.infer<typeof automationViaSchema>;
