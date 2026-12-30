import { z } from 'zod';

import {
  customFieldValuesInputSchema,
  letterConfirmActorInputSchema,
  letterDeliveryOtherInputSchema,
  letterRegistrationInputSchema,
  type ExecuteLetterTransitionResult,
} from '@nodus/contracts';

import { defineTool } from '../tool-definition.js';
import type { ToolContext } from '../tool-definition.js';
import { asArray, asRecord, asTyped, str } from '../projections.js';
import { shortId } from './write-cards.js';
import { buildLetterTransitionCardFields } from './letters-write-card.js';
import { lettersMeta } from './meta/letters.meta.js';

/**
 * Действия по письмам (Ф2, ADR-0048, #1924 W2-06-1): выполнение перехода маршрута —
 * резолюция, регистрация, фиксация отправки иным способом и дальнейшие шаги по кнопкам
 * карточки письма. Внешняя SMTP-отправка (`deliveryMail`) и задачные поля (`description`,
 * `assigneeId`) намеренно исключены из схемы инструмента (ADR-0048 / `LetterWorkflowAdapter`).
 */

const letterFormFieldsSchema = z.object({
  resolution: z.string().trim().min(1).max(5000).optional(),
  executorId: z.uuid().optional(),
  projectId: z.uuid().nullable().optional(),
  observerIds: z.array(z.uuid()).max(50).optional(),
  readerIds: z.array(z.uuid()).max(500).optional(),
  addresseeId: z.uuid().optional(),
  deadline: z.iso.datetime().nullable().optional(),
  customFields: customFieldValuesInputSchema.optional(),
});

const letterTransitionFormSchema = z.object({
  comment: z.string().trim().min(1).max(2000).optional(),
  registration: letterRegistrationInputSchema.optional(),
  deliveryOther: letterDeliveryOtherInputSchema.optional(),
  confirmActor: letterConfirmActorInputSchema.optional(),
  fields: letterFormFieldsSchema.optional(),
});

const transitionInput = z.object({
  letterId: z.uuid(),
  transitionId: z.uuid(),
  /** Поля окна перехода письма (`comment`, `fields`, `registration`, `deliveryOther`, `confirmActor`). */
  form: letterTransitionFormSchema.optional(),
  /** Короткая форма комментария: уходит в `form.comment`. */
  comment: z.string().trim().min(1).max(2000).optional(),
  /** Короткая форма текста резолюции: уходит в `form.fields.resolution`. */
  resolution: z.string().trim().min(1).max(5000).optional(),
  /** Короткая форма исполнителя резолюции: уходит в `form.fields.executorId`. */
  executorId: z.uuid().optional(),
  /** Короткая форма срока резолюции: уходит в `form.fields.deadline`. */
  deadline: z.iso.datetime().optional(),
  /** Обход гейта: передавай `true` только если `letters.transitions` указал «можно обойти с причиной». */
  override: z.boolean().optional(),
  /** Причина обхода гейта — только вместе с `override: true`. */
  reason: z.string().trim().min(1).max(500).optional(),
});

/** Собирает тело `form` для `POST /letters/:id/transitions/:transitionId` без пустых секций. */
function buildLetterTransitionForm(
  input: z.infer<typeof transitionInput>,
): Record<string, unknown> | null {
  const fields: Record<string, unknown> = {
    ...(input.form?.fields ?? {}),
  };
  if (fields.resolution === undefined && input.resolution) fields.resolution = input.resolution;
  if (fields.executorId === undefined && input.executorId) fields.executorId = input.executorId;
  if (fields.deadline === undefined && input.deadline) fields.deadline = input.deadline;

  const form: Record<string, unknown> = {};
  const comment = input.form?.comment ?? input.comment;
  if (comment) form.comment = comment;
  if (input.form?.registration) form.registration = input.form.registration;
  if (input.form?.deliveryOther) form.deliveryOther = input.form.deliveryOther;
  if (input.form?.confirmActor) form.confirmActor = input.form.confirmActor;
  if (Object.keys(fields).length > 0) form.fields = fields;
  return Object.keys(form).length > 0 ? form : null;
}

export const lettersTransitionTool = defineTool({
  ...lettersMeta['letters.transition'],
  id: 'letters.transition',
  title: 'Письма: резолюция/переход',
  description:
    'Выполнить переход письма по id (кнопки маршрута и требования окна из letters.transitions): резолюция, регистрация, подтверждение подписания и другие шаги. ' +
    'Поля окна передавай в form (fields.resolution, fields.executorId, comment, registration и др.); для обхода гейта передай override: true и reason. ' +
    'Не подходит для внешней отправки письма по e-mail (такого инструмента нет). Действие появится карточкой на подтверждение.',
  keywords: [
    'резолюция',
    'переход',
    'кнопка маршрута',
    'зарегистрировать письмо',
    'поручение по письму',
    'resolution',
  ],
  module: 'letters',
  kind: 'write',
  featureFlag: 'correspondence',
  hot: false,
  input: transitionInput,
  api: { method: 'POST', path: '/letters/:id/transitions/:transitionId' },
  build: (input) => {
    const form = buildLetterTransitionForm(input);
    return {
      method: 'POST',
      path: `/letters/${input.letterId}/transitions/${input.transitionId}`,
      body: {
        ...(form ? { form } : {}),
        ...(input.override === true ? { override: true } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      },
    };
  },
  project: (data: ExecuteLetterTransitionResult) => {
    const letter = asTyped<ExecuteLetterTransitionResult>(data)?.letter;
    const id = str(letter?.id);
    if (!letter || !id) return { text: 'Переход выполнен' };
    const subject = str(letter.subject);
    const number = str(letter.regNumber);
    return {
      text: `Письмо обновлено: ${number ? `№${number} ` : ''}«${subject ?? '—'}», id ${id}`,
      entity: {
        href: `?cards=letter:${id}`,
        label: `${number ? `№${number} ` : ''}${subject ?? 'Письмо'}`.trim(),
      },
    };
  },
  card: {
    title: 'Переход по письму',
    summary: async (input, ctx) => {
      const [letter, transition] = await Promise.all([
        readLetter(ctx, input.letterId),
        readTransition(ctx, input.letterId, input.transitionId),
      ]);
      const action = transition?.name ?? 'переход';
      const letterLabel = letter
        ? `письмо ${letter.number ? `№${letter.number} ` : ''}«${letter.subject}»`
        : `письмо id ${shortId(input.letterId)}`;
      return `${action}: ${letterLabel}${transition?.toStageName ? ` → «${transition.toStageName}»` : ''}`;
    },
    fields: async (input, ctx) => {
      const formFields = input.form?.fields;
      const [letter, transition] = await Promise.all([
        readLetter(ctx, input.letterId),
        readTransition(ctx, input.letterId, input.transitionId),
      ]);
      const letterLabel = letter
        ? `${letter.number ? `№${letter.number} ` : ''}«${letter.subject}»`
        : input.letterId;
      return buildLetterTransitionCardFields(
        {
          letterId: input.letterId,
          transitionId: input.transitionId,
          letterLabel,
          transitionName: transition?.name ?? `id ${shortId(input.transitionId)}`,
          toStageName: transition?.toStageName ?? null,
          resolution: formFields?.resolution ?? input.resolution,
          executorId: formFields?.executorId ?? input.executorId,
          deadline: formFields?.deadline !== undefined ? formFields.deadline : input.deadline,
          comment: input.form?.comment ?? input.comment,
          override: input.override,
          reason: input.reason,
          fields: formFields,
          registration: input.form?.registration,
          deliveryOther: input.form?.deliveryOther,
          confirmActor: input.form?.confirmActor,
        },
        ctx,
      );
    },
    consequences:
      'Письмо перейдёт на следующую стадию маршрута, номер и история сохранятся. Переход необратим — отменить его автоматически нельзя.',
  },
});

interface LetterInfo {
  subject: string;
  number: string | null;
}

async function readLetter(ctx: ToolContext, id: string): Promise<LetterInfo | null> {
  try {
    const raw = asRecord(await ctx.read?.(`/letters/${id}`));
    const subject = str(raw?.subject);
    if (!subject) return null;
    // В контракте `LetterDetail` номер письма — `regNumber` (#1924 W2-06-1).
    return {
      subject,
      number: str(raw?.regNumber) ?? str(raw?.number) ?? str(raw?.registeredNumber),
    };
  } catch {
    return null;
  }
}

interface TransitionInfo {
  name: string;
  toStageName: string | null;
}

async function readTransition(
  ctx: ToolContext,
  letterId: string,
  transitionId: string,
): Promise<TransitionInfo | null> {
  try {
    for (const raw of asArray(await ctx.read?.(`/letters/${letterId}/transitions`))) {
      const transition = asRecord(raw);
      if (str(transition?.id) !== transitionId) continue;
      return {
        name: str(transition?.name) ?? 'переход',
        toStageName: str(transition?.toStageName),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export const lettersWriteTools = [lettersTransitionTool];
