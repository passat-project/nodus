import { useEffect, useMemo, useRef, useState } from 'react';
import type { ExecuteTransitionBody } from '@nodus/contracts';
import { effectiveWindowSections, PRESS_WINDOW_SECTION_KINDS, ui } from '@nodus/contracts';
import { Dialog, DialogContent } from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';
import { useMessagesLookup } from '../../chat/message-lookup-api.js';
import {
  dialogWidthClass,
  FormStepperHeader,
  FormUnsavedCloseDialog,
} from '../../forms/form-stepper.js';
import { buildExecuteBody } from './build-execute-body.js';
import { selectedDraftAttachments } from './draft-files.js';
import { stepInputsBody, stepInputsComplete, useStepInputsState } from './step-inputs-block.js';
import {
  extraUnvalidatedBlockers,
  OverrideConfirmDialog,
  unmetConditionLabels,
} from './override-confirm-dialog.js';
import {
  buildWindowSectionApi,
  TransitionWindowBody,
  TransitionWindowHeader,
} from './transition-window-body.js';
import { TransitionWindowFooter } from './transition-window-footer.js';
import { emptyDraft, useWindowDraft, draftMessageIds } from './use-window-draft.js';
import { PREVIEW_CONTEXT, splitWindowPages } from './window-labels.js';
import {
  windowCanSubmit,
  windowConditionLines,
  type WindowConditionLine,
} from './window-conditions.js';
import type { TransitionWindowProps } from './window-context.js';

/** Ошибка отправки, которую окно показывает у себя (422/409 от сервера). */
export type { TransitionWindowError, WindowSource } from './window-context.js';

/** Снимок пользовательского ввода (без авто-вычисляемых `projectComposition` и `projectCompositionMeta`). */
function userDirtySnapshot(draft: ReturnType<typeof emptyDraft>): string {
  return JSON.stringify({ ...draft, projectComposition: null, projectCompositionMeta: null });
}

/**
 * Окно перехода (#380): диалог по центру, разделы по настройке кнопки ∪
 * гейтам, живой список условий, пессимистичная отправка. `mode="preview"` —
 * настоящее окно без данных; `variant="press"` — окно своей отметки (#434):
 * те же разделы, но без гейтов (кворум проверяется при последнем нажатии).
 *
 * Монтирует сессию только при `open` с ключом `(transition.id, entityId, variant, mode)`,
 * чтобы при закрытии/повторном открытии или смене кнопки черновик, страница и локальные
 * флаги всегда сбрасывались начисто (W16-14).
 */
export function TransitionWindow(props: TransitionWindowProps) {
  if (!props.open) return null;
  const sessionKey = `${props.transition.id}:${props.context?.entityId ?? ''}:${props.variant ?? 'transition'}:${props.mode}`;
  return <TransitionWindowSession key={sessionKey} {...props} />;
}

/** Внутренняя смонтированная сессия открытого окна перехода. */
function TransitionWindowSession({
  open,
  mode,
  transition,
  context,
  submitting,
  error,
  onCancel,
  onSubmit,
  onOpenChecklist,
  onOpenSubtasks,
  gate,
  renderSection,
  variant = 'transition',
  title,
  submitLabel,
}: TransitionWindowProps) {
  const effectiveContext = mode === 'preview' ? (context ?? PREVIEW_CONTEXT) : context;
  const draftState = useWindowDraft(effectiveContext, transition.formPrefill);
  const { draft } = draftState;
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [closeConfirm, setCloseConfirm] = useState(false);
  // Синхронная блокировка повторного вызова `onSubmit` в одном тике до ре-рендера `submitting` (W16-02).
  const submittingRef = useRef(false);
  useEffect(() => {
    if (!submitting) submittingRef.current = false;
  }, [submitting, error, open]);
  const initialDraftJson = useMemo(
    () =>
      effectiveContext
        ? userDirtySnapshot(emptyDraft(effectiveContext, transition.formPrefill))
        : '',
    [effectiveContext, transition.formPrefill],
  );
  const defaultReturn = effectiveContext?.pressReturn?.defaultUserIds;
  // В личном окне сбора (`variant="press"`) шаги кнопки не спрашиваются, не блокируют
  // отправку и не подменяют подпись кнопки на «Создать» (#1109).
  const stepDescriptors = variant === 'transition' ? (transition.stepInputs ?? []) : [];
  // Окно-форма создания задачи (#463): подтверждение — «Создать», не имя кнопки.
  const createsTask = stepDescriptors.some((d) => d.form !== null || d.rows);
  const [stepInputs, setStepInputs] = useStepInputsState(transition.id, stepDescriptors);
  const [pressReturnUserIds, setPressReturnUserIds] = useState<string[]>([
    ...(defaultReturn ?? []),
  ]);

  const sections = useMemo(() => {
    const all = effectiveWindowSections(transition.form, { validators: transition.validators });
    return variant === 'press'
      ? all.filter(
          (section) =>
            section.origin === 'form' &&
            (PRESS_WINDOW_SECTION_KINDS as readonly string[]).includes(section.kind),
        )
      : all;
  }, [transition.form, transition.validators, variant]);
  const pages = useMemo(
    () => splitWindowPages(sections, ui.projectScheme.forms.defaultFirstPage),
    [sections],
  );
  const safePageIndex = Math.min(pageIndex, Math.max(0, pages.length - 1));
  const currentPage = pages[safePageIndex] ?? {
    label: ui.projectScheme.forms.defaultFirstPage,
    items: sections.filter((section) => section.kind !== 'page_break'),
  };
  const isMultiPage = pages.length > 1;
  const isLastPage = safePageIndex >= pages.length - 1;
  const isDirty =
    mode === 'live' && initialDraftJson !== '' && userDirtySnapshot(draft) !== initialDraftJson;
  const conversationId = effectiveContext?.conversationId ?? null;
  const resultIds = draftMessageIds(draft);
  const { data: resultMessages } = useMessagesLookup(
    conversationId,
    resultIds,
    conversationId !== null,
  );
  const attachmentCount = selectedDraftAttachments(draft, resultMessages?.items ?? []).length;

  const lines = useMemo<WindowConditionLine[]>(
    () =>
      variant === 'transition' && effectiveContext
        ? windowConditionLines({
            transition,
            context: effectiveContext,
            draft,
            attachmentCount,
          })
        : [],
    [variant, transition, effectiveContext, draft, attachmentCount],
  );
  // Внешние причины без собственного валидатора (`decider_vacant`, `scheme_milestone`) тоже
  // считаются невыполненными условиями и требуют обхода с причиной (#1449).
  const extraBlockers =
    variant === 'transition' ? extraUnvalidatedBlockers(transition.blockedBy) : [];
  const formSectionsReady =
    Boolean(effectiveContext) &&
    windowCanSubmit({
      sections,
      lines: [],
      draft,
      spentMinutes: effectiveContext!.spentMinutes,
    }) &&
    (!effectiveContext?.pressReturn || pressReturnUserIds.length > 0) &&
    stepInputsComplete(stepDescriptors, stepInputs);
  const allOk = lines.every((line) => line.ok) && extraBlockers.length === 0;
  const canSubmit = formSectionsReady && allOk;
  const canOverride =
    variant === 'transition' &&
    mode === 'live' &&
    transition.canOverride &&
    !allOk &&
    formSectionsReady;
  const unmetItems = unmetConditionLabels(
    lines,
    extraBlockers,
    effectiveContext?.customFieldDefinitions ?? gate?.definitions ?? [],
  );

  const canNextPage =
    mode === 'preview' ||
    (effectiveContext
      ? windowCanSubmit({
          sections: currentPage.items,
          lines: [],
          draft,
          spentMinutes: effectiveContext.spentMinutes,
        })
      : false);

  /** Запрос закрытия окна: блокируется во время отправки (W16-13), при несохранённом вводе спрашивает подтверждение (#468). */
  function requestCancel() {
    if (submitting) return;
    if (isDirty) {
      setCloseConfirm(true);
      return;
    }
    onCancel();
  }

  const api = buildWindowSectionApi({
    context: effectiveContext,
    draftState,
    sections,
    mode,
    variant,
    submitting,
    renderSection,
    transition,
  });

  const bodyWithReturn = (body: ExecuteTransitionBody): ExecuteTransitionBody => {
    const form = {
      ...(body.form ?? {}),
      ...(pressReturnUserIds.length > 0 ? { pressReturnUserIds } : {}),
      ...(stepDescriptors.length > 0 ? { steps: stepInputsBody(stepDescriptors, stepInputs) } : {}),
    };
    return Object.keys(form).length > 0 ? { ...body, form } : body;
  };

  function submit() {
    if (!api || !canSubmit || submitting || submittingRef.current || mode === 'preview') return;
    submittingRef.current = true;
    onSubmit(bodyWithReturn(buildExecuteBody({ sections, context: api.context, draft })));
  }

  function submitOverride(reason: string) {
    if (
      !api ||
      !canOverride ||
      mode === 'preview' ||
      submitting ||
      submittingRef.current ||
      !reason.trim()
    ) {
      return;
    }
    if (effectiveContext?.pressReturn && pressReturnUserIds.length === 0) return;
    submittingRef.current = true;
    setOverrideOpen(false);
    onSubmit(bodyWithReturn(buildExecuteBody({ sections, context: api.context, draft })), {
      override: true,
      reason: reason.trim(),
    });
  }

  const widthClass =
    transition.form?.windowWidth === 'wide' || isMultiPage
      ? dialogWidthClass(transition.form?.windowWidth, isMultiPage)
      : 'max-w-[calc(100vw-1rem)] sm:max-w-[640px]';

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) requestCancel();
        }}
      >
        <DialogContent
          showCloseButton={false}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            if (submitting) event.preventDefault();
          }}
          // Ctrl/⌘+Enter — главная кнопка окна (на последней странице — отправка, иначе «Далее»).
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              if (isLastPage) {
                if (canSubmit) submit();
                else if (canOverride) setOverrideOpen(true);
              } else if (canNextPage) {
                setPageIndex((prev) => Math.min(pages.length - 1, prev + 1));
              }
            }
          }}
          className={cn(
            'flex max-h-[90dvh] flex-col gap-0 overflow-hidden rounded-[14px] p-0',
            widthClass,
          )}
        >
          <TransitionWindowHeader
            title={title ?? (transition.form?.title || transition.name)}
            currentStageName={effectiveContext?.currentStageName}
            toStageName={transition.toStageName}
            showClose={isMultiPage}
            disabled={Boolean(submitting)}
            onClose={requestCancel}
          />
          <FormStepperHeader
            pages={pages}
            currentIndex={safePageIndex}
            onSelectPage={setPageIndex}
          />

          <TransitionWindowBody
            safePageIndex={safePageIndex}
            isLastPage={isLastPage}
            variant={variant}
            mode={mode}
            submitting={submitting}
            effectiveContext={effectiveContext}
            stepDescriptors={stepDescriptors}
            stepInputs={stepInputs}
            setStepInputs={setStepInputs}
            pressReturnUserIds={pressReturnUserIds}
            setPressReturnUserIds={setPressReturnUserIds}
            api={api}
            items={currentPage.items}
            validators={transition.validators}
            error={error}
          />

          <div className="shrink-0 px-5 pb-4">
            <TransitionWindowFooter
              lines={lines}
              reasons={transition.blockedBy}
              gate={gate}
              onOpenChecklist={onOpenChecklist}
              onOpenSubtasks={onOpenSubtasks}
              canOverride={canOverride}
              onRequestOverride={() => setOverrideOpen(true)}
              onCancel={requestCancel}
              onSubmit={submit}
              canSubmit={canSubmit}
              submitting={submitting}
              isPreview={mode === 'preview'}
              submitText={submitLabel ?? (createsTask ? ui.common.create : transition.name)}
              pageIndex={safePageIndex}
              pageCount={pages.length}
              onPrevPage={() => setPageIndex((prev) => Math.max(0, prev - 1))}
              onNextPage={() => setPageIndex((prev) => Math.min(pages.length - 1, prev + 1))}
              canNextPage={canNextPage}
            />
          </div>
        </DialogContent>
      </Dialog>
      <OverrideConfirmDialog
        open={overrideOpen}
        unmetItems={unmetItems}
        submitting={submitting}
        backLabel={ui.tasks.overrideDialog.backToFill}
        onBack={() => setOverrideOpen(false)}
        onConfirm={submitOverride}
      />
      <FormUnsavedCloseDialog
        open={closeConfirm}
        onStay={() => setCloseConfirm(false)}
        onDiscard={() => {
          setCloseConfirm(false);
          onCancel();
        }}
      />
    </>
  );
}
