import { Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  ExecuteTransitionBody,
  TransitionBlockReason,
  WorkflowTransition,
} from '@nodus/contracts';
import { effectiveWindowSections, PRESS_WINDOW_SECTION_KINDS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Textarea } from '@nodus/ui/components/textarea';
import { useMessagesLookup } from '../../chat/message-lookup-api.js';
import { gateReasonsText } from '../../tasks/transition-error.js';
import { buildExecuteBody } from './build-execute-body.js';
import { ConditionsList } from './conditions-list.js';
import { PressReturnSection } from './press-return-section.js';
import {
  StepInputsBlock,
  stepInputsBody,
  stepInputsComplete,
  type StepInputsValue,
} from './step-inputs-block.js';
import type { GateDetailsHost } from './gate-details.js';
import { SubmissionBlock } from './submission-block.js';
import { useWindowDraft, draftMessageIds } from './use-window-draft.js';
import { missingLabel, PREVIEW_CONTEXT, sectionTitle } from './window-labels.js';
import {
  windowCanSubmit,
  windowConditionLines,
  type WindowConditionLine,
} from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';
import {
  WindowSection,
  type RenderWindowSection,
  type WindowSectionApi,
} from './window-sections.js';

/** Ошибка отправки, которую окно показывает у себя (422/409 от сервера). */
export interface TransitionWindowError {
  missing?: string[];
  reasons?: TransitionBlockReason[];
}

/** Всё, что окну нужно от кнопки: переход и действие без смены статуса
 *  (#633) кормят его одним типом. `toStageName` — только у перехода: у
 *  действия статус не меняется, стрелки в шапке нет. */
export type WindowSource = Pick<
  WorkflowTransition,
  'id' | 'name' | 'form' | 'formPrefill' | 'validators' | 'blockedBy' | 'canOverride' | 'stepInputs'
> & { toStageName?: string };

/**
 * Окно перехода (#380): диалог по центру, разделы по настройке кнопки ∪
 * гейтам, живой список условий, пессимистичная отправка. `mode="preview"` —
 * настоящее окно без данных; `variant="press"` — окно своей отметки (#434):
 * те же разделы, но без гейтов (кворум проверяется при последнем нажатии).
 */
export function TransitionWindow({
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
}: {
  open: boolean;
  mode: 'live' | 'preview';
  transition: WindowSource;
  context: TransitionWindowContext | null;
  submitting?: boolean;
  error?: TransitionWindowError | null;
  onCancel: () => void;
  onSubmit: (body: ExecuteTransitionBody, override?: { override: true; reason: string }) => void;
  onOpenChecklist?: () => void;
  onOpenSubtasks?: () => void;
  gate?: GateDetailsHost;
  /** Разделы сущности, которые рисует хост (регистрация письма, #55). */
  renderSection?: RenderWindowSection;
  variant?: 'transition' | 'press';
  title?: string;
  submitLabel?: string;
}) {
  const effectiveContext = mode === 'preview' ? (context ?? PREVIEW_CONTEXT) : context;
  const {
    draft,
    setFields,
    setTime,
    setResultText,
    setComment,
    setRegistration,
    setDeliveryMail,
    setDeliveryOther,
    setConfirmActor,
    addFiles,
    toggleFile,
    toggleMessage,
  } = useWindowDraft(effectiveContext, transition.formPrefill);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const defaultReturn = effectiveContext?.pressReturn?.defaultUserIds;
  const stepDescriptors = transition.stepInputs ?? [];
  // Окно-форма создания задачи (#463): подтверждение — «Создать», не имя кнопки.
  const createsTask = stepDescriptors.some((d) => d.form !== null || d.rows);
  const [stepInputs, setStepInputs] = useState<StepInputsValue>({});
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
  const conversationId = effectiveContext?.conversationId ?? null;
  const resultIds = draftMessageIds(draft);
  const { data: resultMessages } = useMessagesLookup(
    conversationId,
    resultIds,
    conversationId !== null,
  );
  const attachmentCount = (resultMessages?.items ?? []).reduce(
    (sum, message) =>
      sum +
      message.attachments.filter(
        (a) => a.kind === 'image' || a.kind === 'video' || a.kind === 'file',
      ).length,
    0,
  );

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
  const canSubmit =
    (effectiveContext
      ? windowCanSubmit({
          sections,
          lines,
          draft,
          spentMinutes: effectiveContext.spentMinutes,
        })
      : false) &&
    (!effectiveContext?.pressReturn || pressReturnUserIds.length > 0) &&
    stepInputsComplete(stepDescriptors, stepInputs);
  const allOk = lines.every((line) => line.ok);
  const canOverride =
    variant === 'transition' &&
    mode === 'live' &&
    transition.canOverride &&
    !allOk &&
    (!effectiveContext?.pressReturn || pressReturnUserIds.length > 0);

  const api: WindowSectionApi | null = effectiveContext
    ? {
        context: effectiveContext,
        draft,
        disabled: mode === 'preview' || Boolean(submitting),
        focusResult: sections.some((s) => s.kind === 'result') && !draft.resultText.trim(),
        focusComment:
          sections.some((s) => s.kind === 'comment' && s.required) && !draft.comment.trim(),
        setFields,
        setTime,
        setResultText,
        setComment,
        addFiles,
        toggleFile,
        toggleMessage,
        setRegistration,
        setDeliveryMail,
        setDeliveryOther,
        setConfirmActor,
        renderSection: mode === 'live' ? renderSection : undefined,
        // Замки окна (#496, Р4): метка «Закрепится после «…»» у полей.
        lockKeys: transition.form?.enabled
          ? (transition.form.locks ?? []).map((lock) => lock.key)
          : [],
        transitionName: transition.name,
      }
    : null;

  const bodyWithReturn = (body: ExecuteTransitionBody): ExecuteTransitionBody => {
    const form = {
      ...(body.form ?? {}),
      ...(pressReturnUserIds.length > 0 ? { pressReturnUserIds } : {}),
      ...(stepDescriptors.length > 0 ? { steps: stepInputsBody(stepDescriptors, stepInputs) } : {}),
    };
    return Object.keys(form).length > 0 ? { ...body, form } : body;
  };

  function submit() {
    if (!api || !canSubmit || submitting || mode === 'preview') return;
    onSubmit(bodyWithReturn(buildExecuteBody({ sections, context: api.context, draft })));
  }

  function submitOverride() {
    if (!api || submitting || !overrideReason.trim()) return;
    if (effectiveContext?.pressReturn && pressReturnUserIds.length === 0) return;
    onSubmit(bodyWithReturn(buildExecuteBody({ sections, context: api.context, draft })), {
      override: true,
      reason: overrideReason.trim(),
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        // Ctrl/⌘+Enter — главная кнопка окна (как в конвейере «Новые», #55).
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            submit();
          }
        }}
        className="flex max-h-[90vh] max-w-[640px] flex-col gap-4 overflow-hidden rounded-[14px] p-5 sm:max-w-[640px]"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>{title ?? (transition.form?.title || transition.name)}</DialogTitle>
          {transition.toStageName ? (
            <DialogDescription>
              {effectiveContext?.currentStageName} {ui.tasks.window.stageArrow}{' '}
              {transition.toStageName}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          {variant === 'transition' && effectiveContext?.pressReturn ? (
            <PressReturnSection
              pressReturn={effectiveContext.pressReturn}
              selected={pressReturnUserIds}
              onChange={setPressReturnUserIds}
            />
          ) : null}
          {variant === 'transition' && stepDescriptors.length > 0 ? (
            <StepInputsBlock
              descriptors={stepDescriptors}
              value={stepInputs}
              disabled={mode === 'preview' || Boolean(submitting)}
              onChange={setStepInputs}
            />
          ) : null}
          {effectiveContext?.submission ? (
            <SubmissionBlock
              submission={effectiveContext.submission}
              conversationId={effectiveContext.conversationId}
            />
          ) : null}

          {api ? (
            <div className="flex flex-col gap-4">
              {sections.map((section) => (
                <section key={section.kind} className="flex flex-col gap-1.5">
                  {/* У «Полей» своих подписей хватает — общий заголовок
                      «Поля задачи» дублировал их (вердикт владельца 07.12). */}
                  {section.kind === 'fields' ? null : <NodeLabel label={sectionTitle(section)} />}
                  {section.hint ? (
                    <p className="text-xs break-words text-muted-foreground">{section.hint}</p>
                  ) : null}
                  <WindowSection section={section} api={api} />
                </section>
              ))}
            </div>
          ) : null}

          {error ? (
            <p className="text-xs text-danger" role="alert">
              {ui.tasks.window.submitFailed}
              {error.missing && error.missing.length > 0
                ? ` (${error.missing.map(missingLabel).join(', ')})`
                : ''}
              {error.reasons && error.reasons.length > 0
                ? ` — ${ui.tasks.processBlockedMissing} ${gateReasonsText(error.reasons)}`
                : ''}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-col gap-3 border-t-0 pt-1">
          <ConditionsList
            lines={lines}
            reasons={transition.blockedBy}
            gate={gate}
            onOpenChecklist={onOpenChecklist}
            onOpenSubtasks={onOpenSubtasks}
          />
          {canOverride && overrideOpen ? (
            <Textarea
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              maxLength={500}
              placeholder={ui.tasks.overrideReason}
              aria-label={ui.tasks.overrideReason}
              className="min-h-14 text-sm"
            />
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={onCancel} disabled={Boolean(submitting)}>
              {ui.common.cancel}
            </Button>
            {canOverride && !overrideOpen ? (
              <Button variant="outline" onClick={() => setOverrideOpen(true)}>
                {ui.tasks.overrideGate}
              </Button>
            ) : null}
            {canOverride && overrideOpen ? (
              <Button
                variant="outline"
                disabled={!overrideReason.trim() || submitting}
                onClick={submitOverride}
              >
                {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
                {ui.tasks.overrideGate}
              </Button>
            ) : null}
            <Button
              disabled={!canSubmit || Boolean(submitting) || mode === 'preview'}
              onClick={submit}
              aria-busy={submitting || undefined}
            >
              {submitting ? <Loader2 className="size-4 animate-spin" strokeWidth={1.75} /> : null}
              {submitLabel ?? (createsTask ? ui.common.create : transition.name)}
            </Button>
          </DialogFooter>
          {mode === 'preview' ? (
            <p className="text-xs text-muted-foreground">{ui.tasks.window.previewNote}</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
