import { z } from 'zod';

/** Базовые перечисления и ссылка модуля проектов (#52, ADR-0030). */

/** Видимость: открытый виден всем, секретный — только участию (+ `project.view_secret`). */
export const projectVisibilitySchema = z.enum(['open', 'secret']);
export type ProjectVisibility = z.infer<typeof projectVisibilitySchema>;

/** Действует / завершён / в архиве (производная для обратной совместимости, #856). */
export const projectStatusSchema = z.enum(['active', 'completed', 'archived']);
export type ProjectStatus = z.infer<typeof projectStatusSchema>;

/** Цвет-идентичность проекта (ключи темы, I15). */
export const projectColorSchema = z.enum(['blue', 'green', 'amber', 'pink', 'sky', 'terra']);
export type ProjectColor = z.infer<typeof projectColorSchema>;

/** Источник участия сотрудника в проекте. */
export const projectParticipantSourceSchema = z.enum([
  'manager',
  'assistant',
  'task',
  'member',
  'observer',
]);
export type ProjectParticipantSource = z.infer<typeof projectParticipantSourceSchema>;

/** Ручное участие в секретном проекте: участник / наблюдатель. */
export const projectMembershipKindSchema = z.enum(['member', 'observer']);
export type ProjectMembershipKind = z.infer<typeof projectMembershipKindSchema>;

/** Происхождение наблюдателя: приглашён / создатель / вступил сам. */
export const projectObserverKindSchema = z.enum(['invited', 'creator', 'joined']);
export type ProjectObserverKind = z.infer<typeof projectObserverKindSchema>;

/** Бизнес-роль сотрудника в проекте (не источник `ProjectParticipant.source`):
 *  `participant` объединяет `task` и `member`. Один словарь на журнал проектов,
 *  фильтры, схемы проектов и источники решающих (#433, #38). */
export const projectRoleSchema = z.enum(['manager', 'assistant', 'participant', 'observer']);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

/** Короткая ссылка на проект (задачи, письма, канал). */
export const projectRefSchema = z.object({
  id: z.uuid(),
  code: z.string().min(1).nullable(),
  name: z.string().min(1),
  color: projectColorSchema,
  /** Видимость проекта (`open` | `secret`): для индикации замка и пикеров без доп. запроса (#1794). */
  visibility: projectVisibilitySchema.optional(),
  /** Есть ли у текущего пользователя доступ к карточке проекта (`false` у внешнего участника задачи закрытого проекта, #1794). */
  accessible: z.boolean().optional(),
});
export type ProjectRef = z.infer<typeof projectRefSchema>;
