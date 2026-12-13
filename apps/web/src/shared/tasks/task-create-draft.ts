import type {
  CreateTaskBody,
  CreationFieldKey,
  CreationForm,
  CustomFieldDefinition,
  RoleLabels,
  TaskListItem,
} from '@nodus/contracts';
import {
  creationPresetValue,
  hasCreationPreset,
  isTitleHidden,
  missingCreateFields,
  slotLabel,
  withCreateBodyValue,
  creationSlots,
} from '@nodus/contracts';

import type { DraftChecklistItem } from './task-checklist-sheet.js';
import { taskSourceLine, type TaskSource } from './task-source.js';

/**
 * Черновик единого окна создания (#432, Р9): верх зафиксирован (название и
 * тип), низ — эффективная форма выбранного типа. Значения хранятся по КЛЮЧУ
 * слота (`description`, `assignee`, `cf.<id>`…), поэтому смена типа сохраняет
 * совместимые значения, а «не хватает» считается той же грамматикой, что на
 * сервере (`missingCreateFields`).
 */

/** Заполнение окна конкретным входом (плюсик колонки, подзадача, «Создать задачу»). */
export interface TaskCreatePrefill {
  typeId?: string;
  title?: string;
  description?: string;
  /** Ответственный из карточки сотрудника (он сам). */
  assigneeId?: string;
  parentId?: string;
  parentNumber?: number;
  /** Плюсик колонки «Моего плана»: после успеха вставить карточку в колонку. */
  personalStageId?: string;
  /** Плюсик доски проекта: стадия и проект. */
  stageId?: string;
  projectId?: string;
  /** «Задача» на узле дерева структуры (#467): узел подставлен пресетом;
   *  при обычном создании с проектом поле «Структура» спрашивает узел само. */
  nodeId?: string;
  /** «Создать задачу» из сообщения чата (#863). */
  sourceMessageId?: string;
  /** Источник задачи — сообщение чата или встреча: компактная ссылка в окне,
   *  в описание добавляется при отправке (поле остаётся чистым). */
  source?: TaskSource;
  /** Строка контекста окна («Подзадача к ПП-123», «Из сообщения», «Из встречи»). */
  contextLabel?: string;
  onCreated?: (task: TaskListItem) => void;
}

export interface TaskCreateDraft {
  title: string;
  typeId: string | null;
  /** Значения по ключам слотов. */
  values: Record<string, unknown>;
  /** Узел структуры проекта (#467): обязателен при выборе проекта, у
   *  которого уже есть узлы; подзадача наследует узел родителя на сервере. */
  nodeId: string | null;
  /** Чип «Чек-лист»: пункты, введённые в окне. */
  checklist: DraftChecklistItem[];
  /** Чип «Планируемое время», минуты. */
  plannedMinutes: number | null;
}

/** Чистое окно: название и совместимые значения — из заполнения входа. */
export function emptyDraft(prefill: TaskCreatePrefill = {}): TaskCreateDraft {
  const values: Record<string, unknown> = {};
  if (prefill.description?.trim()) values.description = prefill.description;
  if (prefill.assigneeId) values.assignee = prefill.assigneeId;
  if (prefill.projectId) values.project = prefill.projectId;
  return {
    title: prefill.title ?? '',
    typeId: prefill.typeId ?? null,
    values,
    nodeId: prefill.nodeId ?? null,
    checklist: [],
    plannedMinutes: null,
  };
}

export function withTitle(draft: TaskCreateDraft, title: string): TaskCreateDraft {
  return { ...draft, title };
}

/** Смена типа НЕ стирает значения: они живут по ключу, а показываются только
 *  те, что есть в форме нового типа (Р9). */
export function withType(draft: TaskCreateDraft, typeId: string): TaskCreateDraft {
  return { ...draft, typeId };
}

export function withValue(
  draft: TaskCreateDraft,
  key: CreationFieldKey,
  value: unknown,
): TaskCreateDraft {
  const values = { ...draft.values };
  if (value === null || value === undefined || value === '') delete values[key];
  else values[key] = value;
  return { ...draft, values };
}

export function withNode(draft: TaskCreateDraft, nodeId: string | null): TaskCreateDraft {
  return { ...draft, nodeId };
}

/** Равенство значений черновика (примитивы/списки/деньги): префилл обновляет
 *  слот только пока человек его не тронул. */
export function sameDraftValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

/** След формульного префилла окна (Р12): что подставила формула и что
 *  человек правил руками. Живёт в ref окна, чтобы ре-эвал не зависел от
 *  идентичности объектов. */
export interface FormulaPrefillTrace {
  /** Слоты, в которых сейчас стоит НЕтронутое формульное значение. */
  auto: Readonly<Record<string, unknown>>;
  /** Слоты, которые человек правил: очистка — тоже правка (A8-3). */
  touched: ReadonlySet<string>;
}

/**
 * Применение посчитанного префилла к черновику (Р12, A8-3/A8-4): формула
 * обновляет только НЕтронутые слоты; исчезнувший из формулы авто-слот
 * очищается, ручное значение и осознанная очистка не затираются; протухшие
 * метки удаляются, чтобы следующий ре-эвал не считал слот формульным.
 */
export function applyFormulaPrefill(
  draft: TaskCreateDraft,
  incoming: Readonly<Record<string, unknown>>,
  trace: FormulaPrefillTrace,
): { draft: TaskCreateDraft; auto: Record<string, unknown> } {
  const auto: Record<string, unknown> = { ...trace.auto };
  let next = draft;
  // 1) Слот пропал из формулы: снимаем только авто-значение (человек его не
  //    трогал); ручное/очищенное остаётся, метка больше не актуальна.
  for (const key of Object.keys(auto)) {
    if (key in incoming) continue;
    if (!trace.touched.has(key) && sameDraftValue(next.values[key], auto[key])) {
      next = withValue(next, key as CreationFieldKey, null);
    }
    delete auto[key];
  }
  // 2) Пришедшие значения: только слоты, которых человек не касался.
  for (const [key, value] of Object.entries(incoming)) {
    if (trace.touched.has(key)) continue;
    const current = next.values[key];
    const untouched = current === undefined || (key in auto && sameDraftValue(current, auto[key]));
    if (!untouched) {
      delete auto[key];
      continue;
    }
    next = withValue(next, key as CreationFieldKey, value);
    auto[key] = value;
  }
  return { draft: next, auto };
}

/** Человеческая строка «Не хватает: …» (подписи слотов формы). */
export function missingTextOf(
  missing: readonly CreationFieldKey[],
  form: CreationForm,
  roleLabels: RoleLabels | undefined,
  definitions: readonly CustomFieldDefinition[],
): string {
  return missing
    .map((key) =>
      slotLabel(
        creationSlots(form).find((slot) => slot.key === key) ?? {
          key,
          label: null,
          required: true,
          preset: null,
        },
        { roleLabels, definitions },
      ),
    )
    .join(', ');
}

export function withChecklist(
  draft: TaskCreateDraft,
  checklist: DraftChecklistItem[],
): TaskCreateDraft {
  return { ...draft, checklist };
}

export function withPlanned(
  draft: TaskCreateDraft,
  plannedMinutes: number | null,
): TaskCreateDraft {
  return { ...draft, plannedMinutes };
}

/** Тело из черновика: только значения слотов (ввод → поля API). */
export function draftBody(draft: TaskCreateDraft): CreateTaskBody {
  let body: CreateTaskBody = {
    title: draft.title.trim(),
    ...(draft.typeId ? { typeId: draft.typeId } : {}),
  };
  for (const [key, value] of Object.entries(draft.values)) {
    body = withCreateBodyValue(body, key as CreationFieldKey, value);
  }
  return body;
}

/** «Не хватает» для активной кнопки: обязательные поля формы без значения.
 *  Ответственного сервер ставит сам (постановщик) — он не в списке. */
export function missingFor(form: CreationForm, draft: TaskCreateDraft): CreationFieldKey[] {
  return missingCreateFields(form, draftBody(draft), { defaultsFilled: new Set(['assignee']) });
}

/** Итоговое тело: значения формы + заполнение входа (колонка, проект,
 *  родитель, источник) + чипы. Чипы шлют блоки, только если включены формой. */
export function buildCreateBody(
  draft: TaskCreateDraft,
  prefill: TaskCreatePrefill,
  form: CreationForm,
): CreateTaskBody {
  // Тело — только видимые слоты АКТИВНОЙ формы: скрытые слоты ставит сервер,
  // а значение, оставшееся от прежнего типа, не должно уезжать невидимо (Р9, #1390).
  const allowed = new Set(
    creationSlots(form)
      .filter((slot) => slot.preset === null)
      .map((slot) => slot.key),
  );
  const visibleValues = Object.fromEntries(
    Object.entries(draft.values).filter(([key]) => allowed.has(key as CreationFieldKey)),
  );
  const body = draftBody({
    ...draft,
    // При скрытом названии (#437) не уносим случайный текст от прежнего типа —
    // сервер гарантированно соберёт заголовок по формуле (или «Тип №номер»).
    title: isTitleHidden(form) ? '' : draft.title,
    values: visibleValues,
  });
  // Ссылка-связка из окна «Создать задачу»: в поле описания её нет (длинный
  // URL занимал весь textarea), но в сохранённую задачу она попадает — иначе
  // связка с сообщением или встречей пропала бы из карточки (#863, #471).
  const description = [
    body.description,
    prefill.source ? taskSourceLine(prefill.source) : undefined,
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 5000);
  const projectPreset = hasCreationPreset(form, 'project');
  const rawProjectPreset = creationPresetValue(form, 'project');
  const knownProjectPreset =
    typeof rawProjectPreset === 'string' && rawProjectPreset.length > 0 ? rawProjectPreset : null;
  // Актуальный проект, по которому окно строило список папок (совпадает с `TaskCreateWindow`):
  // выбранный в черновике проект важнее `prefill.projectId`, иначе при переключении типов
  // `buildCreateBody` расходится с валидацией структуры окна (#1390).
  const draftProjectId =
    typeof draft.values.project === 'string' && draft.values.project.length > 0
      ? draft.values.project
      : undefined;
  const placeProjectId = draftProjectId ?? prefill.projectId;
  // При скрытом пресете `project` чужие `projectId` и `nodeId` из контекста
  // открытия не пробрасываются — проект ставит сервер (#1390).
  const keepNode =
    !projectPreset || (knownProjectPreset !== null && knownProjectPreset === placeProjectId);
  const effectiveNodeId = keepNode ? (draft.nodeId ?? prefill.nodeId) : null;
  const fallbackProjectId = projectPreset ? undefined : placeProjectId;
  const withPrefill: CreateTaskBody = {
    ...body,
    ...(description ? { description } : {}),
    ...(prefill.personalStageId ? { personalStageId: prefill.personalStageId } : {}),
    ...(prefill.stageId ? { stageId: prefill.stageId } : {}),
    ...(prefill.parentId ? { parentId: prefill.parentId } : {}),
    ...(prefill.sourceMessageId ? { sourceMessageId: prefill.sourceMessageId } : {}),
    // Узел структуры: выбор в окне создания (если у проекта есть узлы) или
    // пресет «+ задача» на узле; подзадача наследует узел родителя сервером.
    ...(effectiveNodeId ? { nodeId: effectiveNodeId } : {}),
    // Проект и ответственный из входа — если форма их не показала. Проект,
    // подставленный системой (единственный у типа, #665), живёт в значениях
    // черновика — без этого он терялся в формах без слота «Проект».
    ...(!body.projectId && fallbackProjectId ? { projectId: fallbackProjectId as string } : {}),
    ...(!body.assigneeId && prefill.assigneeId ? { assigneeId: prefill.assigneeId } : {}),
    ...(form.chips.includes('checklist') && draft.checklist.length > 0
      ? { checklist: draft.checklist.map((item) => item.text) }
      : {}),
    ...(form.chips.includes('planned') && draft.plannedMinutes
      ? { plannedMinutes: draft.plannedMinutes }
      : {}),
  };
  return withPrefill;
}
