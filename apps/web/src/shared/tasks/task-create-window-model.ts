import type {
  CreationFieldKey,
  CreationFieldSlot,
  CreationForm,
  CustomFieldDefinition,
  ProcessType,
} from '@nodus/contracts';
import {
  creationPresetValue,
  creationSlots,
  customFieldIdOfKey,
  hasCreationPreset,
  hasPairedRow,
  isFormDecor,
  isTitleHidden,
  pastDateCreateFields,
  typeConfigOf,
  typeCreationFormOf,
  ui,
} from '@nodus/contracts';

import { defaultTaskType } from '../api/process-types-api.js';
import {
  applyFormulaPrefill,
  draftBody,
  missingFor,
  missingTextOf,
  withNode,
  withTitle,
  withValue,
  type TaskCreateDraft,
} from './task-create-draft.js';
import { syncDraftPlace, typeAllowedAtPlace, type ProjectPlaceRef } from './task-create-scope.js';
import type { TaskCreateStructureState } from './task-create-structure.js';

/** Форма без типа (типы не загрузились): пустая — низ окна покажет заглушку. */
export const EMPTY_FORM: CreationForm = { fields: [], chips: [] };

/** Окно с двумя половинами в строке — широкий вариант (#496, Р2): узкое
 *  окно сложило бы пару в одну колонку. */
export function wideWindow(form: CreationForm): boolean {
  return hasPairedRow(
    form.fields,
    (element) => !isFormDecor(element) && element.preset === null && element.width === 'half',
  );
}

/** Ключ названия в трассе префилла: человек тронул — формула не затирает. */
export const TITLE_KEY = 'title';

/** Слоты формул окна + формула названия (#496, Р7) отдельным псевдо-слотом.
 *  При `hideTitle: true` (#437) формула названия считается сервером при
 *  сохранении (после выдачи номеров), поэтому на клиенте её не префиллим. */
export function withTitleSlot(form: CreationForm): CreationFieldSlot[] {
  const slots = creationSlots(form);
  if (!form.titleFormula || isTitleHidden(form)) return slots;
  return [
    ...slots,
    {
      key: TITLE_KEY as CreationFieldKey,
      label: null,
      required: false,
      preset: null,
      formula: form.titleFormula,
    },
  ];
}

/** Предпросмотр из редактора маршрута: тип и ЧЕРНОВАЯ форма узла «Создание». */
export interface TaskCreatePreview {
  type: ProcessType;
  form: CreationForm;
}

/**
 * Значения по умолчанию «подразделение автора» для видимых слотов окна создания (#437):
 * если у атрибута настроено `defaultValue.kind === 'author_department'` и у пользователя
 * задано подразделение, поле предзаполняется сразу в окне (с возможностью поменять руками).
 */
export function authorDepartmentPrefill(
  form: CreationForm,
  definitions: readonly CustomFieldDefinition[],
  departmentId: string | null | undefined,
): Record<string, string> {
  if (!departmentId) return {};
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const result: Record<string, string> = {};
  for (const slot of creationSlots(form)) {
    if (slot.preset !== null || slot.formula) continue;
    const fieldId = customFieldIdOfKey(slot.key);
    if (!fieldId) continue;
    const definition = byId.get(fieldId);
    if (definition?.defaultValue?.kind === 'author_department') {
      result[slot.key] = departmentId;
    }
  }
  return result;
}

/** Применяет автоподстановку «подразделение автора» к нетронутым пустым полям черновика. */
export function applyAuthorDepartmentDefaults(
  draft: TaskCreateDraft,
  defaults: Record<string, string>,
  touched: ReadonlySet<string>,
): TaskCreateDraft {
  let next = draft;
  for (const [key, value] of Object.entries(defaults)) {
    if (touched.has(key) || next.values[key] !== undefined) continue;
    next = withValue(next, key as CreationFieldKey, value);
  }
  return next;
}

/** Возвращает доступные типы процессов для текущего места создания (проект + узел).
 *  Если окно открыто с вкладки конкретного типа (`preferredTypeId`, #438), этот тип
 *  остаётся в списке даже при `withoutProject: false` (если он не привязан к папке),
 *  чтобы сотрудник сразу видел выбранный тип и просто указал проект в форме. */
export function filterCreatableTypes(
  candidates: readonly ProcessType[],
  preview: boolean,
  draftNodeId: string | null,
  nodes: readonly { id: string; kindId: string | null }[],
  projectId: string | undefined,
  projectPlaces: readonly ProjectPlaceRef[],
  preferredTypeId?: string | null,
): ProcessType[] {
  if (preview) return [...candidates];
  const nodeKindId = draftNodeId
    ? (nodes.find((node) => node.id === draftNodeId)?.kindId ?? null)
    : null;
  const projectTypeId = projectPlaces.find((item) => item.id === projectId)?.typeId ?? null;
  return candidates.filter((type) => {
    if (typeAllowedAtPlace(type, { projectTypeId, nodeKindId }, projectPlaces)) return true;
    if (!preferredTypeId || type.id !== preferredTypeId || projectTypeId !== null) return false;
    const scope = typeConfigOf(type).creation;
    return scope.folderKindId === null;
  });
}

/** Вычисляет производные флаги валидации, недостающих полей и dirty-состояние окна создания. */
export function computeTaskCreateState(params: {
  shownType: ProcessType | undefined;
  form: CreationForm;
  draft: TaskCreateDraft;
  initial: TaskCreateDraft;
  autoTypeId: string | null;
  fieldDefs: readonly CustomFieldDefinition[];
  invalidKeys: ReadonlySet<string>;
  structureRequired: boolean;
  structureLoading: boolean;
  preview: boolean;
  companyTimezone: string;
}) {
  const { shownType, form, draft, initial, autoTypeId, fieldDefs, invalidKeys } = params;
  const missing = shownType ? missingFor(form, draft) : [];
  const pastDateKeys = shownType
    ? pastDateCreateFields(form, draftBody(draft), new Date(), params.companyTimezone)
    : [];
  const shownInvalidKeys =
    pastDateKeys.length > 0 ? new Set([...invalidKeys, ...pastDateKeys]) : invalidKeys;
  const projectPreset = hasCreationPreset(form, 'project');
  const missingStructure = params.structureRequired && draft.nodeId === null;
  const missingProject =
    shownType !== undefined &&
    !projectPreset &&
    !typeConfigOf(shownType).creation.withoutProject &&
    !draft.values.project &&
    !missing.includes('project');
  const titleReady = isTitleHidden(form) || draft.title.trim().length > 0;
  const canSubmit =
    !params.preview &&
    titleReady &&
    missing.length === 0 &&
    !missingProject &&
    pastDateKeys.length === 0 &&
    !missingStructure &&
    !params.structureLoading &&
    shownType !== undefined;
  const roleLabels = shownType ? typeConfigOf(shownType).card.roleLabels : undefined;
  const missingText = [
    missingTextOf(missing, form, roleLabels, fieldDefs),
    ...(missingProject ? [ui.tasks.project] : []),
    ...(missingStructure ? [ui.structure.taskNodeLabel] : []),
  ]
    .filter(Boolean)
    .join(', ');
  const missingCount = missing.length + (missingProject ? 1 : 0) + (missingStructure ? 1 : 0);
  const normalizedDraft =
    draft.typeId === autoTypeId ? { ...draft, typeId: initial.typeId } : draft;
  const dirty = JSON.stringify(normalizedDraft) !== JSON.stringify(initial);
  return { pastDateKeys, shownInvalidKeys, canSubmit, missingText, missingCount, dirty };
}

/** Текст основной кнопки отправки окна создания с учётом исправления доступа к секретному проекту. */
export function taskCreateSubmitLabel(fixing: boolean, fixable: boolean): string {
  if (fixing) return ui.taskCreate.secretMembersAdding;
  if (fixable) return ui.taskCreate.secretMembersAdd;
  return ui.common.create;
}

/**
 * Вычисляет доступные типы, отображаемый тип, синхронизацию места и активную форму
 * для окна создания задачи (#665).
 */
export function resolveWindowTypeAndForm(params: {
  creatable: readonly ProcessType[] | undefined;
  preview?: TaskCreatePreview;
  draft: TaskCreateDraft;
  nodes: readonly { id: string; kindId: string | null }[];
  projectId: string | undefined;
  projectPlaces: readonly ProjectPlaceRef[];
  preferredTypeId?: string | null;
  /** Форма создания, подобранная сервером через `resolve-creation` (#1808 Р9). */
  resolvedForm?: CreationForm;
}) {
  const {
    creatable,
    preview,
    draft,
    nodes,
    projectId,
    projectPlaces,
    preferredTypeId,
    resolvedForm,
  } = params;
  const candidates = preview ? [preview.type] : (creatable ?? []);
  const types = filterCreatableTypes(
    candidates,
    Boolean(preview),
    draft.nodeId,
    nodes,
    projectId,
    projectPlaces,
    preferredTypeId,
  );
  const shownType: ProcessType | undefined =
    preview?.type ?? types.find((type) => type.id === draft.typeId) ?? defaultTaskType(types);
  const synced = shownType ? syncDraftPlace(draft, shownType, projectId, projectPlaces) : null;
  const form =
    preview?.form ?? resolvedForm ?? (shownType ? typeCreationFormOf(shownType) : EMPTY_FORM);
  return { types, shownType, synced, form };
}

/**
 * При смене активной ветки старта сохраняет введённые значения общих видимых слотов
 * и очищает поля, отсутствующие в новой форме создания (#1808 Р9).
 */
export function pruneDraftForForm(draft: TaskCreateDraft, nextForm: CreationForm): TaskCreateDraft {
  const allowed = new Set<string>(
    creationSlots(nextForm)
      .filter((slot) => slot.preset === null)
      .map((slot) => slot.key),
  );
  const keepProject = !hasCreationPreset(nextForm, 'project');
  const nextValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(draft.values)) {
    if (allowed.has(key) || (key === 'project' && keepProject)) {
      nextValues[key] = value;
    }
  }
  return { ...draft, values: nextValues };
}

/** Пустое состояние структуры, когда скрытый пресет уводит задачу из текущего проекта (#1390). */
const EMPTY_STRUCTURE: TaskCreateStructureState = {
  nodes: [],
  loading: false,
  required: false,
  visible: false,
};

/**
 * Эффективный контекст проекта и видимости структуры для окна создания (#1390):
 * когда форма задаёт скрытый пресет `project`, чужой `prefill.projectId` не должен
 * требовать выбора папки другого проекта и подмешивать его формулы.
 */
export function resolveEffectiveProjectContext(
  form: CreationForm,
  placeProjectId: string | undefined,
  structure?: TaskCreateStructureState,
): {
  /** Проект, чей контекст используют формулы окна (известный пресет или выбранный проект). */
  formulaProjectId: string | null;
  /** Подходит ли загруженная структура `placeProjectId` целевому проекту создания. */
  structureMatchesProject: boolean;
  /** Структура, показываемая в окне и учитываемая в `canSubmit`. */
  shownStructure: TaskCreateStructureState;
} {
  if (!hasCreationPreset(form, 'project')) {
    return {
      formulaProjectId: placeProjectId ?? null,
      structureMatchesProject: true,
      shownStructure: structure ?? EMPTY_STRUCTURE,
    };
  }
  const raw = creationPresetValue(form, 'project');
  const knownPresetId = typeof raw === 'string' && raw.length > 0 ? raw : null;
  const structureMatchesProject = knownPresetId !== null && knownPresetId === placeProjectId;
  return {
    formulaProjectId: knownPresetId,
    structureMatchesProject,
    shownStructure: structureMatchesProject && structure ? structure : EMPTY_STRUCTURE,
  };
}

/** Следы автозаполнения и ручных правок окна создания (сбрасываются при открытии). */
export interface TaskCreateTrackingRefs {
  autoFilled: Record<string, unknown>;
  touched: Set<string>;
  autoTitle: string | null;
  autoType: string | null;
}

/** Создаёт чистый набор следов автозаполнения и ручных правок. */
export function createTrackingRefs(): TaskCreateTrackingRefs {
  return { autoFilled: {}, touched: new Set(), autoTitle: null, autoType: null };
}

/**
 * Применяет формульные значения и формульное название к черновику, не затирая
 * поля и название, уже отредактированные пользователем (#496, #632).
 */
export function mergeFormulaPrefillIntoDraft(
  prev: TaskCreateDraft,
  values: Record<string, unknown>,
  refs: TaskCreateTrackingRefs,
): TaskCreateDraft {
  const { title: formulaTitle, ...slotValues } = values;
  const applied = applyFormulaPrefill(prev, slotValues, {
    auto: refs.autoFilled,
    touched: refs.touched,
  });
  refs.autoFilled = applied.auto;
  const titleUntouched =
    !refs.touched.has(TITLE_KEY) && (prev.title === '' || prev.title === refs.autoTitle);
  if (typeof formulaTitle === 'string' && titleUntouched) {
    refs.autoTitle = formulaTitle;
    return withTitle(applied.draft, formulaTitle);
  }
  return applied.draft;
}

/** Обрабатывает нажатие Esc внутри диалога создания (сначала закрывает вложенный чек-лист/локальные поповеры). */
export function handleCreateDialogEscape(
  event: { preventDefault: () => void; target: EventTarget | null },
  checklistOpen: boolean,
  closeChecklist: () => void,
): void {
  if (checklistOpen) {
    event.preventDefault();
    closeChecklist();
  } else if ((event.target as Element | null)?.closest?.('[data-esc-local]')) {
    event.preventDefault();
  }
}

/**
 * Обновляет значение слота при ручной правке пользователем:
 * помечает ключ как тронутый, снимает авто-префилл и сбрасывает узел при смене проекта.
 */
export function applyManualFieldChange(
  draft: TaskCreateDraft,
  key: CreationFieldKey,
  value: unknown,
  refs: TaskCreateTrackingRefs,
): TaskCreateDraft {
  refs.touched.add(key);
  delete refs.autoFilled[key];
  const next = withValue(draft, key, value);
  return key === 'project' && value !== draft.values.project ? withNode(next, null) : next;
}
