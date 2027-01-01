import { BadgeCheck, X } from 'lucide-react';
import type { EffectiveSection, WorkflowTransition, WorkflowValidatorDto } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { DialogDescription, DialogHeader, DialogTitle } from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';

import { PressReturnSection } from './press-return-section.js';
import type { ResultSectionStatus } from './result-draft.js';
import { StepInputsBlock, type StepInputsValue } from './step-inputs-block.js';
import { SubmissionBlock } from './submission-block.js';
import { TransitionWindowError as TransitionWindowErrorView } from './transition-window-footer.js';
import { sectionTitle } from './window-labels.js';
import type { TransitionWindowContext, TransitionWindowError } from './window-context.js';
import { mergeFieldRefs, type useWindowDraft, type WindowDraft } from './use-window-draft.js';
import {
  WindowSection,
  type RenderWindowSection,
  type WindowSectionApi,
} from './window-sections.js';

/** Шапка окна перехода: заголовок, крестик на одной оси (для многошаговых окон) и маршрут стадий (#468). */
export function TransitionWindowHeader({
  title,
  currentStageName,
  toStageName,
  showClose,
  disabled,
  onClose,
}: {
  title: string;
  currentStageName?: string;
  toStageName?: string;
  showClose: boolean;
  disabled: boolean;
  onClose: () => void;
}) {
  return (
    <DialogHeader className="shrink-0 gap-1 px-5 pt-3.5 pb-3">
      <div className="flex items-center justify-between gap-2">
        <DialogTitle className="leading-none">{title}</DialogTitle>
        {showClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.common.close}
            title={ui.common.close}
            disabled={disabled}
            onClick={onClose}
            className="-mr-2 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        ) : null}
      </div>
      {toStageName ? (
        <DialogDescription>
          {currentStageName} {ui.tasks.window.stageArrow} {toStageName}
        </DialogDescription>
      ) : null}
    </DialogHeader>
  );
}

/** Собирает множество обязательных ключей полей из валидаторов перехода (#1441). */
function requiredFieldKeysOf(
  validators: readonly WorkflowValidatorDto[] | undefined,
  variant: 'transition' | 'press',
): ReadonlySet<string> {
  const keys = new Set<string>();
  if (variant !== 'transition' || !validators) return keys;
  for (const validator of validators) {
    if (validator.kind === 'fields_required') {
      for (const field of validator.fields) keys.add(field);
    }
  }
  return keys;
}

/** Определяет, обязательна ли секция окна для заполнения — рисует звёздочку `*` у заголовка (#1441). */
function isSectionRequired(
  section: EffectiveSection,
  validators: readonly WorkflowValidatorDto[],
  variant: 'transition' | 'press',
  spentMinutes: number,
): boolean {
  switch (section.kind) {
    case 'comment':
      return section.required;
    case 'registration':
    case 'delivery_mail':
    case 'delivery_other':
    case 'confirm_actor':
      return true;
    case 'result':
      return variant === 'transition' && validators.some((v) => v.kind === 'result_present');
    case 'result_files':
      return variant === 'transition' && validators.some((v) => v.kind === 'result_files');
    case 'time':
      return (
        variant === 'transition' &&
        spentMinutes <= 0 &&
        validators.some((v) => v.kind === 'time_logged')
      );
    default:
      return false;
  }
}

/** Собирает API разделов окна перехода из черновика и метаданных перехода. */
export function buildWindowSectionApi(params: {
  context: TransitionWindowContext | null;
  draftState: ReturnType<typeof useWindowDraft>;
  /** Эффективный черновик (с подставленным текстом legacy-сообщения чата, #2090). */
  effectiveDraft?: WindowDraft;
  sections: readonly EffectiveSection[];
  mode: 'live' | 'preview';
  variant?: 'transition' | 'press';
  submitting?: boolean;
  renderSection?: RenderWindowSection;
  transition: Pick<WorkflowTransition, 'form' | 'name'> & {
    validators?: WorkflowTransition['validators'];
  };
}): WindowSectionApi | null {
  const {
    context,
    draftState,
    effectiveDraft,
    sections,
    mode,
    variant = 'transition',
    submitting,
    renderSection,
    transition,
  } = params;
  if (!context) return null;
  const draft = effectiveDraft ?? draftState.draft;
  // Подмешиваем выбранные в этой сессии окна ссылки, чтобы они переживали переключение страниц (W16-19).
  const mergedContext =
    draftState.pickedRefs.length > 0
      ? {
          ...context,
          customFieldRefs: mergeFieldRefs(context.customFieldRefs, draftState.pickedRefs),
        }
      : context;
  return {
    context: mergedContext,
    draft,
    disabled: mode === 'preview' || Boolean(submitting),
    focusResult: sections.some((s) => s.kind === 'result') && !draft.resultText.trim(),
    focusComment: sections.some((s) => s.kind === 'comment' && s.required) && !draft.comment.trim(),
    setFields: draftState.setFields,
    addFieldRefs: draftState.addFieldRefs,
    setTime: draftState.setTime,
    setResultText: draftState.setResultText,
    setComment: draftState.setComment,
    addFiles: draftState.addFiles,
    toggleFile: draftState.toggleFile,
    detachCarried: draftState.detachCarried,
    removeDirectFile: draftState.removeDirectFile,
    setRegistration: draftState.setRegistration,
    setDeliveryMail: draftState.setDeliveryMail,
    setDeliveryOther: draftState.setDeliveryOther,
    setConfirmActor: draftState.setConfirmActor,
    setProjectComposition: draftState.setProjectComposition,
    setProjectCompositionSelection: draftState.setProjectCompositionSelection,
    setProjectCompositionMeta: draftState.setProjectCompositionMeta,
    renderSection: mode === 'live' ? renderSection : undefined,
    lockKeys: transition.form?.enabled ? (transition.form.locks ?? []).map((lock) => lock.key) : [],
    requiredFieldKeys: requiredFieldKeysOf(transition.validators, variant),
    transitionName: transition.name,
  };
}

/** Прокручиваемое тело текущей страницы окна перехода (`TransitionWindow`, #468). */
export function TransitionWindowBody({
  safePageIndex,
  isLastPage,
  variant,
  mode,
  submitting,
  effectiveContext,
  stepDescriptors,
  stepInputs,
  setStepInputs,
  pressReturnUserIds,
  setPressReturnUserIds,
  api,
  items,
  validators = [],
  resultStatus = null,
  error,
}: {
  safePageIndex: number;
  isLastPage: boolean;
  variant: 'transition' | 'press';
  mode: 'live' | 'preview';
  submitting?: boolean;
  effectiveContext: TransitionWindowContext | null;
  stepDescriptors: NonNullable<WorkflowTransition['stepInputs']>;
  stepInputs: StepInputsValue;
  setStepInputs: (next: StepInputsValue) => void;
  pressReturnUserIds: string[];
  setPressReturnUserIds: (next: string[]) => void;
  api: WindowSectionApi | null;
  items: readonly EffectiveSection[];
  /** Валидаторы перехода — определяют звёздочку `*` у обязательных секций (#1441). */
  validators?: readonly WorkflowValidatorDto[];
  /** Статус предзаполненного итога в шапке секции «Итог работы» (#2090). */
  resultStatus?: ResultSectionStatus | null;
  error?: TransitionWindowError | null;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
      {safePageIndex === 0 && variant === 'transition' && effectiveContext?.pressReturn ? (
        <PressReturnSection
          pressReturn={effectiveContext.pressReturn}
          selected={pressReturnUserIds}
          onChange={setPressReturnUserIds}
        />
      ) : null}
      {isLastPage && variant === 'transition' && stepDescriptors.length > 0 ? (
        <StepInputsBlock
          descriptors={stepDescriptors}
          value={stepInputs}
          disabled={mode === 'preview' || Boolean(submitting)}
          onChange={setStepInputs}
        />
      ) : null}
      {safePageIndex === 0 && effectiveContext?.submission ? (
        <SubmissionBlock
          submission={effectiveContext.submission}
          conversationId={effectiveContext.conversationId}
        />
      ) : null}

      {api ? (
        <div className="flex flex-col gap-4">
          {items.map((section, idx) => {
            const required = isSectionRequired(
              section,
              validators,
              variant,
              effectiveContext?.spentMinutes ?? 0,
            );
            return (
              <section key={`${section.kind}:${idx}`} className="flex flex-col gap-1.5">
                {section.kind === 'fields' ? null : (
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1">
                      <NodeLabel label={sectionTitle(section)} className="min-w-0" />
                      {required ? (
                        <>
                          <span aria-hidden className="text-label leading-none text-danger">
                            *
                          </span>
                          <span className="sr-only">{ui.taskCreate.requiredMark}</span>
                        </>
                      ) : null}
                    </div>
                    {section.kind === 'result' && resultStatus ? (
                      <ResultStatusLabel status={resultStatus} />
                    ) : null}
                  </div>
                )}
                {'hint' in section && section.hint ? (
                  <p className="text-xs break-words text-muted-foreground">{section.hint}</p>
                ) : null}
                <WindowSection section={section} api={api} />
              </section>
            );
          })}
        </div>
      ) : null}

      <TransitionWindowErrorView error={error ?? null} />
    </div>
  );
}

/** Тихая метка статуса предзаполненного итога в строке заголовка «Итог работы» (#2090). */
function ResultStatusLabel({ status }: { status: ResultSectionStatus }) {
  if (status === 'new_version') {
    return (
      <span data-testid="result-section-status" className="shrink-0 text-xs text-muted-foreground">
        {ui.tasks.window.resultStatusNewVersion}
      </span>
    );
  }
  const label =
    status === 'from_chat'
      ? ui.tasks.window.resultStatusFromChat
      : ui.tasks.window.resultStatusReady;
  return (
    <span
      data-testid="result-section-status"
      className="inline-flex shrink-0 items-center gap-1 text-xs text-success"
    >
      <BadgeCheck className="size-[0.7rem] shrink-0" strokeWidth={1.75} aria-hidden />
      <span>{label}</span>
    </span>
  );
}
