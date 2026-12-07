import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  DEFAULT_COMPANY_TIMEZONE,
  ErrorCode,
  companyDate,
  errorMessages,
  isFormDecor,
  isTitleHidden,
  ui,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

import { useAuthStore } from '../auth-store.js';
import { useCreatableProcessTypes } from '../api/process-types-api.js';
import { useCreateTask } from '../api/task-create.js';
import { useCanManageWorkflows } from '../api/use-can-manage-workflows.js';
import { useCustomFieldDefinitions } from '../custom-fields/queries.js';
import { TaskChecklistSheet } from './task-checklist-sheet.js';
import { TaskCreateChips } from './task-create-chips.js';
import { TaskCreateActions } from './task-create-actions.js';
import { TaskCreateHead } from './task-create-head.js';
import {
  emptyDraft,
  withChecklist,
  withNode,
  withTitle,
  type TaskCreateDraft,
  type TaskCreatePrefill,
} from './task-create-draft.js';
import { type CreateFailure } from './task-create-errors.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { TaskCreateFormBody } from './task-create-form-body.js';
import { FormSkeleton } from './task-create-skeleton.js';
import { TaskCreateFailure } from './task-create-secret-members.js';
import { useTaskCreateSecretFix } from './task-create-secret-fix.js';
import { TaskCreateSourceLink } from './task-create-source-link.js';
import { TaskCreateStructure, useTaskCreateStructure } from './task-create-structure.js';
import { chooseTypeAtPlace } from './task-create-scope.js';
import { TaskCreateTypeField } from './task-create-type-field.js';
import { useProjectPlaces } from './use-project-places.js';
import { taskCreateSubmit } from './task-create-submit.js';
import { useCreationFormulaPrefill } from './use-creation-formula-prefill.js';
import {
  TITLE_KEY,
  applyAuthorDepartmentDefaults,
  applyManualFieldChange,
  authorDepartmentPrefill,
  computeTaskCreateState,
  createTrackingRefs,
  handleCreateDialogEscape,
  mergeFormulaPrefillIntoDraft,
  resolveWindowTypeAndForm,
  wideWindow,
  withTitleSlot,
  type TaskCreatePreview,
} from './task-create-window-model.js';

export type { TaskCreatePreview };

/**
 * Единое окно создания задачи (#432, В1/Р9): верх зафиксирован — строка
 * названия с крестиком и тип, низ — форма выбранного типа, перестраивается
 * на лету. Значения живут в черновике по ключу слота: смена типа не стирает
 * совместимое. «Создать» неактивна, пока пусто название или обязательное
 * поле; живая строка «Не хватает: …» — `aria-describedby`. Создание
 * пессимистичное: номер, стадию и скрытые значения назначает сервер.
 *
 * Правый край ровный (вердикт владельца 26.10.2026): крестик — кнопка-иконка
 * по центру строки названия, ⚙ типа — такая же кнопка в той же колонке, поле
 * названия и поле типа кончаются на одной вертикали. Клик мимо окно не
 * закрывает (канон заполняемых окон); Esc сначала закрывает вложенный лист
 * чек-листа и ввод плана — Radix ловит Esc на document в capture раньше их
 * обработчиков, поэтому гасим его здесь (`onEscapeKeyDown`, gotchas).
 *
 * `preview` — «Посмотреть окно» редактора: настоящее окно по центру экрана с
 * черновой формой, поля живые (видно «Не хватает»), отправки нет.
 */
export function TaskCreateWindow({
  open,
  prefill,
  preview,
  onClose,
}: {
  open: boolean;
  prefill: TaskCreatePrefill | null;
  preview?: TaskCreatePreview;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const authUser = useAuthStore((state) => state.user);
  const companyTimezone = authUser?.companyTimezone ?? DEFAULT_COMPANY_TIMEZONE;
  const companyToday = companyDate(new Date(), companyTimezone);
  const canManage = useCanManageWorkflows();
  const create = useCreateTask();
  const { data: creatable, isLoading } = useCreatableProcessTypes();
  const { data: definitions } = useCustomFieldDefinitions('task');
  const initial = useMemo(() => emptyDraft(prefill ?? {}), [prefill]);
  const [draft, setDraft] = useState<TaskCreateDraft>(initial);
  const [invalidKeys, setInvalidKeys] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const projectId = (draft.values.project as string | undefined) ?? prefill?.projectId;
  const structure = useTaskCreateStructure(projectId, prefill?.parentId);
  // «Где создаётся» (#665): место решает, какие типы предлагать, и
  // подставляет единственный проект под тип.
  const projectPlaces = useProjectPlaces();
  // След формульного префилла (Р12) и автоподстановок: сбрасывается при
  // каждом открытии окна (A8-4).
  const trackingRef = useRef(createTrackingRefs());

  // Чистое окно при каждом открытии и смене заполнения (плюсик другой
  // колонки) — рендер-тайм сброс, канон React (аудит #45). `seq` — сигнал
  // «черновик пересоздан»: эффект префилла обязан примениться заново, иначе
  // после переоткрытия окно останется без формульных значений.
  const [shownFor, setShownFor] = useState({ open, initial, seq: 0 });
  // Сброс в этом же рендере: `draft` ещё старый, поэтому блок подстановки
  // типа ниже обязан молчать — иначе он затрёт `initial` (проект из префилла)
  // и окно покажет «Без проекта».
  const resetPending = shownFor.open !== open || (open && shownFor.initial !== initial);
  if (resetPending) {
    setShownFor({ open, initial, seq: shownFor.seq + 1 });
    if (open) {
      setDraft(initial);
      setInvalidKeys(new Set());
      setFailure(null);
      setChecklistOpen(false);
      setExpanded(false);
      trackingRef.current = createTrackingRefs();
    }
  }

  // Предпросмотр редактора показывает выбранный тип всегда: место ещё не
  // выбрано, фильтровать нечего (#665).
  const { types, shownType, synced, form } = resolveWindowTypeAndForm({
    creatable,
    preview,
    draft,
    nodes: structure.nodes,
    projectId,
    projectPlaces,
    preferredTypeId: prefill?.typeId ?? null,
  });
  if (open && !preview && !resetPending && synced) {
    trackingRef.current.autoType = synced.autoType;
    setDraft(synced.draft);
  }
  const typesLoading = !preview && isLoading;
  // Префилл формульных слотов (#632, Р12): считается при открытии и смене
  // места (проект/папка/родитель); значение остаётся редактируемым.
  const formulaPrefill = useCreationFormulaPrefill({
    slots: withTitleSlot(form),
    hostKind: shownType?.category === 'letter' ? 'letter' : 'task',
    projectId: projectId ?? null,
    nodeId: draft.nodeId,
    parentId: prefill?.parentId ?? null,
    enabled: open && !preview,
  });
  // Что из черновика подставлено формулой и ещё не тронуто человеком:
  // ре-эвал при смене места обновляет только такие слоты, ручной ввод и
  // осознанная очистка не затираются, а исчезнувший из формулы слот
  // очищается (Р12, A8-3). Название (#496, Р7) — та же логика: формула
  // подставляет, пока человек не тронул поле.
  useEffect(() => {
    if (formulaPrefill.version === 0) return;
    setDraft((prev) =>
      mergeFormulaPrefillIntoDraft(prev, formulaPrefill.values, trackingRef.current),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- версия и seq — сигналы применения
  }, [formulaPrefill.version, shownFor.seq]);

  const fieldDefs = useMemo(() => definitions ?? [], [definitions]);
  // Автоподстановка «подразделение автора» для атрибутов с этим умолчанием (#437):
  // поле заполнено сразу в окне, человек видит значение и может его сменить.
  const authorDeptDefaults = useMemo(
    () => authorDepartmentPrefill(form, fieldDefs, authUser?.departmentId),
    [form, fieldDefs, authUser?.departmentId],
  );
  useEffect(() => {
    if (!open || Object.keys(authorDeptDefaults).length === 0) return;
    setDraft((prev) =>
      applyAuthorDepartmentDefaults(prev, authorDeptDefaults, trackingRef.current.touched),
    );
  }, [open, shownFor.seq, authorDeptDefaults]);

  const { pastDateKeys, shownInvalidKeys, canSubmit, missingText, missingCount, dirty } =
    computeTaskCreateState({
      shownType,
      form,
      draft,
      initial,
      autoTypeId: trackingRef.current.autoType,
      fieldDefs,
      invalidKeys,
      structureRequired: structure.required,
      structureLoading: structure.loading,
      preview: Boolean(preview),
      companyTimezone,
    });

  const { submit, retryCreate, editDraft } = taskCreateSubmit({
    create,
    draft,
    prefill,
    form,
    canSubmit,
    setDraft,
    setFailure,
    setInvalidKeys,
    queryClient,
    onClose,
  });

  const { fixable, notice, fixing, fixAndCreate } = useTaskCreateSecretFix({
    failure,
    create,
    retryCreate,
  });

  const isMobile = useIsMobile();
  const compact = isMobile && !expanded;
  const visibleForm = compact
    ? {
        ...form,
        fields: form.fields.filter(
          (s) =>
            !isFormDecor(s) && (s.required || ['assignee', 'deadline', 'project'].includes(s.key)),
        ),
      }
    : form;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        mobileSheet={false}
        data-mobile-form-actions=""
        className={cn(
          'gap-0 overflow-hidden p-0',
          wideWindow(form) ? 'max-w-2xl' : 'max-w-lg',
          isMobile &&
            'inset-x-0 top-auto bottom-[var(--keyboard-inset,0px)] flex w-screen max-w-none translate-x-0 translate-y-0 flex-col border-0 pb-[max(env(safe-area-inset-bottom,0px),4px)] sm:max-w-none',
          isMobile &&
            (compact
              ? 'max-h-[calc(88dvh-var(--keyboard-inset,0px))] rounded-t-2xl rounded-b-none'
              : 'h-[calc(100dvh-var(--keyboard-inset,0px))] max-h-dvh rounded-none pt-[env(safe-area-inset-top,0px)]'),
        )}
        aria-describedby={undefined}
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) =>
          handleCreateDialogEscape(event, checklistOpen, () => setChecklistOpen(false))
        }
      >
        <DialogTitle className="sr-only">{ui.taskCreate.title}</DialogTitle>
        {compact && (
          <span aria-hidden className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-border" />
        )}
        <form
          onSubmit={fixable ? fixAndCreate : submit}
          className={cn(
            'relative flex min-w-0 flex-col',
            isMobile ? 'min-h-0 flex-1' : 'max-h-[80vh]',
          )}
        >
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 pb-3">
            <TaskCreateHead
              title={draft.title}
              hidden={isTitleHidden(form)}
              typeLabel={shownType?.name}
              onTitle={(title) => {
                trackingRef.current.touched.add(TITLE_KEY);
                editDraft(withTitle(draft, title));
              }}
              onClose={onClose}
            />

            <TaskCreateSourceLink
              contextLabel={prefill?.contextLabel}
              url={prefill?.sourceMessageUrl}
            />

            <TaskCreateTypeField
              types={types}
              value={shownType?.id ?? ''}
              disabled={Boolean(preview) || typesLoading || types.length === 0}
              showSettings={!isMobile && canManage && !preview}
              dirty={dirty}
              onChange={(typeId) => {
                trackingRef.current.autoType = null;
                editDraft(chooseTypeAtPlace(draft, typeId, types, projectId, projectPlaces));
                setInvalidKeys(new Set());
              }}
              onLeave={onClose}
            />

            {typesLoading ? (
              <FormSkeleton />
            ) : shownType ? (
              <TaskCreateFormBody
                type={shownType}
                form={visibleForm}
                values={draft.values}
                definitions={fieldDefs}
                invalidKeys={shownInvalidKeys}
                companyToday={companyToday}
                onChange={(key, value) =>
                  editDraft(applyManualFieldChange(draft, key, value, trackingRef.current))
                }
              />
            ) : (
              <p className="text-sm text-muted-foreground">{ui.taskCreate.noTypes}</p>
            )}

            <TaskCreateStructure
              structure={structure}
              value={draft.nodeId}
              onChange={(nodeId) => editDraft(withNode(draft, nodeId))}
            />

            <TaskCreateChips
              chips={compact ? [] : form.chips}
              draft={draft}
              onChange={editDraft}
              onOpenChecklist={() => setChecklistOpen(true)}
            />
            {compact && (
              <Button
                type="button"
                variant="outline"
                className="min-h-12 w-full"
                onClick={() => setExpanded(true)}
              >
                {ui.mobile.card.allFields}
              </Button>
            )}

            {failure ? <TaskCreateFailure failure={failure} {...notice} /> : null}
            {pastDateKeys.length > 0 ? (
              <p id="task-create-past-date" className="text-xs text-danger" aria-live="polite">
                {errorMessages[ErrorCode.PROCESS_TYPE_DATE_IN_PAST]}
              </p>
            ) : null}
            {missingCount > 0 ? (
              <p
                id="task-create-missing"
                className="text-xs text-muted-foreground"
                aria-live="polite"
              >
                {ui.taskCreate.missing} <span className="text-foreground">{missingText}</span>
              </p>
            ) : null}
          </div>

          {/* Кнопки окна — СПРАВА, как во всех окнах портала (вердикт
              владельца 07.11.2026): отмена — тихая, «Создать» — primary. */}
          <TaskCreateActions
            onClose={onClose}
            disabled={!canSubmit || create.isPending || fixing}
            fixing={fixing}
            fixable={fixable}
            missingCount={missingCount}
          />
          {preview ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">{ui.taskCreate.previewNote}</p>
          ) : null}

          <TaskChecklistSheet
            open={checklistOpen}
            items={draft.checklist}
            onChange={(items) => editDraft(withChecklist(draft, items))}
            onClose={() => setChecklistOpen(false)}
          />
        </form>
      </DialogContent>
    </Dialog>
  );
}
