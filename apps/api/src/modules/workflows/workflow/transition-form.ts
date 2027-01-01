import {
  customFieldKey,
  effectiveWindowSections,
  requiredWindowSections,
  transitionFormSchema,
  type EffectiveSection,
  type TransitionForm,
  type TransitionFormInput,
} from '@nodus/contracts';

import type { WorkflowTransitionRules } from '@nodus/contracts';

/**
 * Окно перехода на сервере (#380): разбор формы из БД и сверка введённого
 * с эффективным окном. Неизвестный вид раздела — ошибка (закрытый реестр
 * ADR-0020: правило в данных без исполнителя в коде — ложная безопасность).
 */

/** Свойства поля-объекта и виды оформления, которые этот релиз умеет
 *  показывать (#496, Р3). */
const FIELD_ELEMENT_KEYS = ['key', 'label', 'hint', 'width', 'height'] as const;
const DECOR_KEYS: Record<string, readonly string[]> = {
  heading: ['kind', 'id', 'text'],
  note: ['kind', 'id', 'text'],
  gap: ['kind', 'id'],
  page_break: ['kind', 'id', 'text'],
};

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, source[key]]));
}

/**
 * Удаляет устаревший раздел `result_messages` (#2090) из ранее сохранённых
 * форм маршрутов и раундов сбора в БД. Если в том же окне нет раздела `result`,
 * подставляет `{ kind: 'result' }`, чтобы старая кнопка не осталась без итога.
 */
function stripLegacyResultMessages(sections: readonly unknown[]): unknown[] {
  const hasResult = sections.some(
    (section) =>
      section !== null &&
      typeof section === 'object' &&
      (section as { kind?: unknown }).kind === 'result',
  );
  let insertedFallback = false;
  return sections.flatMap((section) => {
    if (
      section !== null &&
      typeof section === 'object' &&
      (section as { kind?: unknown }).kind === 'result_messages'
    ) {
      if (!hasResult && !insertedFallback) {
        insertedFallback = true;
        return [{ kind: 'result' }];
      }
      return [];
    }
    return [section];
  });
}

/**
 * F5 (#496, I-P1, ADR-0020): элементы раздела «Поля» читаются терпимо —
 * неизвестные свойства поля и неизвестные виды оформления отбрасываются:
 * это только показ, исполнителя у них нет. Устаревший раздел `result_messages`
 * (#2090) также снимается при чтении сохранённых форм БД. Неизвестный РАЗДЕЛ и
 * негодный `locks` по-прежнему дают ошибку разбора — правило в данных без
 * исполнителя в коде было бы ложной безопасностью.
 */
function tolerantFieldElements(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object') return raw;
  const form = raw as { sections?: unknown };
  if (!Array.isArray(form.sections)) return raw;
  return {
    ...form,
    sections: stripLegacyResultMessages(form.sections).map((section: unknown) => {
      const s = section as { kind?: unknown; fields?: unknown } | null;
      if (!s || s.kind !== 'fields' || !Array.isArray(s.fields)) return section;
      return {
        ...s,
        fields: s.fields.flatMap((element: unknown) => {
          if (element === null || typeof element !== 'object') return [element];
          const source = element as Record<string, unknown>;
          if (!('kind' in source)) return [pick(source, FIELD_ELEMENT_KEYS)];
          const allowed = typeof source.kind === 'string' ? DECOR_KEYS[source.kind] : undefined;
          return allowed ? [pick(source, allowed)] : [];
        }),
      };
    }),
  };
}

/** Разбор формы из БД: `{}` → выключенное окно. */
export function parseForm(raw: unknown): TransitionForm {
  return transitionFormSchema.parse(tolerantFieldElements(raw ?? {}));
}

export interface FormInputCheck {
  /** Пропущенные обязательные разделы/ключи (коды контракта). */
  missing: string[];
  /** Введено то, чего нет в эффективном окне. */
  unexpected: string[];
}

const FIELD_KEYS = {
  description: 'description',
  deadline: 'deadline',
  assigneeId: 'assignee',
  plannedMinutes: 'plannedMinutes',
  // Поля письма (#463): ключ ввода → ключ поля окна.
  resolution: 'resolution',
  executorId: 'executor',
  projectId: 'project',
  observerIds: 'observers',
  readerIds: 'readers',
  addresseeId: 'addressee',
  // Поля проекта (#856): плановая дата окончания.
  endDate: 'endDate',
} satisfies Partial<Record<keyof NonNullable<TransitionFormInput['fields']>, string>>;

/** Разрешённое и обязательное содержимое окна по эффективным разделам.
 *  `allowedStepIds` — шаги кнопки: id, которых у неё нет, — лишние. */
export function checkFormInput(
  sections: readonly EffectiveSection[],
  input: TransitionFormInput,
  allowedStepIds?: ReadonlySet<string>,
  options?: { allowPressReturn?: boolean },
): FormInputCheck {
  const allowed = new Set<string>();
  const missing: string[] = [];

  for (const section of sections) {
    switch (section.kind) {
      // Разделы категории писем (#55, #464): содержимое проверяет адаптер —
      // движок лишь требует сам объект и не пускает ключ в чужие окна.
      case 'registration':
        allowed.add('registration');
        if (!input.registration) missing.push('registration');
        break;
      case 'delivery_mail':
        allowed.add('deliveryMail');
        if (!input.deliveryMail) missing.push('delivery_mail');
        break;
      case 'delivery_other':
        allowed.add('deliveryOther');
        if (!input.deliveryOther) missing.push('delivery_other');
        break;
      case 'confirm_actor':
        allowed.add('confirmActor');
        if (!input.confirmActor) missing.push('confirm_actor');
        break;
      case 'fields':
        for (const field of section.fields) allowed.add(`fields.${field}`);
        break;
      case 'time':
        allowed.add('time');
        break;
      case 'result':
      case 'result_files':
        allowed.add('result');
        allowed.add('result.text');
        allowed.add('result.messageIds');
        break;
      case 'comment':
        allowed.add('comment');
        if (section.required && !input.comment?.trim()) missing.push('comment');
        break;
      case 'project_composition':
      case 'folder_tree_preview':
        allowed.add('projectComposition.folders');
        break;
      case 'starter_works':
        allowed.add('projectComposition.workOverrides');
        break;
      case 'page_break':
        break;
    }
  }

  const unexpected: string[] = [];
  if (input.fields) {
    for (const key of Object.keys(input.fields)) {
      // Значения кастомных атрибутов (#431, Р7): клиент шлёт их вложенной
      // картой `fields.customFields.<id>`, окно и гейт адресуют ключом
      // `cf.<id>` — сверяем по приведённому ключу.
      if (key === 'customFields') {
        for (const fieldId of Object.keys(input.fields.customFields ?? {})) {
          if (!allowed.has(`fields.${customFieldKey(fieldId)}`)) {
            unexpected.push(`fields.customFields.${fieldId}`);
          }
        }
        continue;
      }
      const mapped = FIELD_KEYS[key as keyof typeof FIELD_KEYS];
      if (!mapped || !allowed.has(`fields.${mapped}`)) unexpected.push(`fields.${key}`);
    }
  }
  if (input.time && !allowed.has('time')) unexpected.push('time');
  if (input.result && !allowed.has('result')) unexpected.push('result');
  if (input.comment && !allowed.has('comment')) unexpected.push('comment');
  if (input.registration && !allowed.has('registration')) unexpected.push('registration');
  if (input.deliveryMail && !allowed.has('deliveryMail')) unexpected.push('deliveryMail');
  if (input.deliveryOther && !allowed.has('deliveryOther')) unexpected.push('deliveryOther');
  if (input.confirmActor && !allowed.has('confirmActor')) unexpected.push('confirmActor');
  // Выборочный возврат участников сбора допустим только на переходах в стадию с коллективной кнопкой.
  if (input.pressReturnUserIds !== undefined && !options?.allowPressReturn) {
    unexpected.push('pressReturnUserIds');
  }
  if (input.projectComposition) {
    const canFolders = allowed.has('projectComposition.folders');
    const canWorks = allowed.has('projectComposition.workOverrides');
    if (!canFolders && !canWorks) {
      unexpected.push('projectComposition');
    } else {
      if (input.projectComposition.folders.length > 0 && !canFolders) {
        unexpected.push('projectComposition.folders');
      }
      if ((input.projectComposition.workOverrides?.length ?? 0) > 0 && !canWorks) {
        unexpected.push('projectComposition.workOverrides');
      }
    }
  }
  if (input.steps) {
    for (const stepId of Object.keys(input.steps)) {
      // Шаг окна (#436): ввод пишется только в шаги ЭТОЙ кнопки; чужой id
      // иначе молча игнорировался бы исполнителем.
      if (!allowedStepIds || !allowedStepIds.has(stepId)) unexpected.push(`steps.${stepId}`);
    }
  }

  return { missing, unexpected };
}

/** Эффективные разделы кнопки + обязательные (для 422 на DnD без формы). */
export function windowOf(
  form: TransitionForm | null | undefined,
  rules: Pick<WorkflowTransitionRules, 'validators'>,
): { sections: EffectiveSection[]; required: string[] } {
  const sections = effectiveWindowSections(form?.enabled ? form : null, rules);
  return { sections, required: requiredWindowSections(sections) };
}
