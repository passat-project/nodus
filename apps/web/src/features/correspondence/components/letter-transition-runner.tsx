import { useState } from 'react';
import type {
  CustomFieldDefinition,
  CustomFieldRef,
  CustomFieldValue,
  ExecuteLetterTransitionResult,
  LetterDetail,
  TransitionBlockReason,
  WorkflowTransition,
} from '@nodus/contracts';
import {
  ErrorCode,
  OUTGOING_FIELD_IDS,
  errorMessages,
  splitTransitionBlockers,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { TransitionWindow } from '../../../shared/workflow/transition-window/transition-window.js';
import type { TransitionWindowContext } from '../../../shared/workflow/transition-window/window-context.js';
import {
  alreadyRegisteredNumber,
  registrationIssueOf,
  toastLetterTransition,
} from '../api/letters-cache.js';
import { useExecuteLetterTransition } from '../api/letters-mutations.js';
import { LetterBlockedTransitionDialog } from './letter-blocked-dialog.js';
import { ConfirmActorSection } from './outgoing/confirm-actor-section.js';
import { DeliveryMailSection } from './outgoing/delivery-mail-section.js';
import { DeliveryOtherSection } from './outgoing/delivery-other-section.js';
import { RegistrationSection } from './registration/registration-section.js';

/** Префилл окна письма: для исходящих без выбранных подписантов подставляет
 *  `letter.defaultSigners` в `cf.<signers>`, чтобы `buildExecuteBody` увидел
 *  отличие от базового `letter.customFields` и отправил подписантов на сервер. */
export function letterDefaultFormPrefillOf(
  letter: LetterDetail,
  existing?: Readonly<Record<string, CustomFieldValue>>,
): Record<string, CustomFieldValue> | undefined {
  const base = existing ? { ...existing } : {};
  const key = `cf.${OUTGOING_FIELD_IDS.signers}`;
  if (
    letter.direction === 'outgoing' &&
    letter.defaultSigners &&
    letter.defaultSigners.length > 0 &&
    base[key] === undefined
  ) {
    const current = letter.customFields[OUTGOING_FIELD_IDS.signers];
    const hasSigners = Array.isArray(current) && current.length > 0;
    if (!hasSigners) {
      base[key] = letter.defaultSigners.map((u) => u.id);
    }
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

/** Контекст окна для письма: окно знает только стадию и вложения карточки;
 *  поля задачи (описание, сроки, время) у письма не участвуют. Для исходящих
 *  добавляет имена `letter.defaultSigners` в `customFieldRefs`, а само значение
 *  подставляется через `letterDefaultFormPrefillOf` (#464). */
export function letterWindowContextOf(
  letter: LetterDetail,
  customFieldDefinitions: readonly CustomFieldDefinition[] = [],
): TransitionWindowContext {
  const customFields = { ...letter.customFields };
  const customFieldRefs: CustomFieldRef[] = [...letter.customFieldRefs];
  if (
    letter.direction === 'outgoing' &&
    letter.defaultSigners &&
    letter.defaultSigners.length > 0
  ) {
    const existing = customFields[OUTGOING_FIELD_IDS.signers];
    const hasSigners = Array.isArray(existing) && existing.length > 0;
    if (!hasSigners) {
      const seen = new Set(customFieldRefs.map((ref) => `${ref.kind}:${ref.id}`));
      for (const user of letter.defaultSigners) {
        if (seen.has(`user:${user.id}`)) continue;
        customFieldRefs.push({
          kind: 'user',
          id: user.id,
          name: user.displayName,
          avatarUrl: user.avatarUrl,
          archived: false,
        });
      }
    }
  }
  return {
    entityId: letter.id,
    conversationId: null,
    currentStageName: letter.stage.name,
    fields: {
      description: '',
      // Срок письма — дата; окно держит момент (полдень UTC — та же дата в
      // поясе компании), сервер пишет дату.
      deadline: letter.responseDeadline ? `${letter.responseDeadline}T12:00:00.000Z` : null,
      assigneeId: null,
      plannedMinutes: null,
      customFields,
      letter: {
        resolution: letter.resolution ?? '',
        executorId: letter.executor?.id ?? null,
        addresseeId: letter.addressee?.id ?? null,
        projectId: letter.project?.id ?? null,
        observerIds: letter.observers.map((person) => person.id),
        readerIds: letter.readers.map((person) => person.id),
      },
    },
    spentMinutes: 0,
    lastResult: null,
    // Поля окна письма (#463) правит нажавший кнопку: права проверяет сервер
    // (условия кнопки), окно не гасит редакторы.
    access: { canEdit: true, canLogTime: false, canCheck: false },
    submission: null,
    scope: 'entity',
    customFieldDefinitions: [...customFieldDefinitions],
    customFieldRefs,
  };
}

export { toastLetterTransition };

/** Ошибка окна перехода письма (422 — недостающие разделы, 409 — причины гейтов). */
function letterWindowError(
  error: unknown,
): { missing?: string[]; reasons?: TransitionBlockReason[] } | null {
  if (!(error instanceof ApiError)) return null;
  if (
    error.code === ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID &&
    Array.isArray(error.details?.missing)
  ) {
    return { missing: error.details.missing.filter((m): m is string => typeof m === 'string') };
  }
  if (
    error.code === ErrorCode.WORKFLOW_TRANSITION_BLOCKED &&
    Array.isArray(error.details?.reasons)
  ) {
    return { reasons: error.details.reasons as TransitionBlockReason[] };
  }
  return null;
}

/**
 * Запуск кнопок маршрута письма (#55, Р1; обход гейтов — BIZ-04):
 * - переход с окном → `TransitionWindow` с пробросом `override`;
 * - заблокированный переход без окна → диалог причин с обходом при `canOverride`;
 * - свободный переход без окна → сразу на сервер.
 */
export function useLetterTransitionRunner(
  letter: LetterDetail | undefined,
  onDone?: (result: ExecuteLetterTransitionResult) => void,
) {
  const execute = useExecuteLetterTransition();
  const { data: customFieldDefinitions = [] } = useCustomFieldDefinitions('letter');
  const [open, setOpen] = useState<WorkflowTransition | null>(null);
  const [blocked, setBlocked] = useState<WorkflowTransition | null>(null);
  const windowError = letterWindowError(execute.error);
  const issue = registrationIssueOf(execute.error);
  const registrationMissing = windowError?.missing?.includes('registration') ?? false;

  function close() {
    setOpen(null);
    setBlocked(null);
    execute.reset();
  }

  function run(transition: WorkflowTransition) {
    if (!letter || execute.isPending) return;
    execute.reset();
    if (transition.form || (transition.stepInputs?.length ?? 0) > 0) {
      setOpen(transition);
      return;
    }
    if (transition.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(transition.blockedBy, {
        canEdit: true,
        canLogTime: false,
        canCheck: false,
      });
      // Вводные гейты (поля) без внешних блокеров открывают окно ввода даже без формы (#1453).
      if (windowFixable.length > 0 && external.length === 0) setOpen(transition);
      else setBlocked(transition);
      return;
    }
    execute.mutate(
      { letterId: letter.id, transition, body: {}, wasUnregistered: letter.registeredAt === null },
      {
        onSuccess: (result) => {
          onDone?.(result);
        },
      },
    );
  }

  const prefill = letter && open ? letterDefaultFormPrefillOf(letter, open.formPrefill) : undefined;
  const dialog = letter ? (
    <>
      {open ? (
        <TransitionWindow
          open
          mode="live"
          transition={prefill ? { ...open, formPrefill: prefill } : open}
          context={letterWindowContextOf(letter, customFieldDefinitions)}
          submitting={execute.isPending}
          error={windowError}
          onCancel={close}
          onSubmit={(body, override) => {
            const payload = override ? { ...body, ...override } : body;
            execute.mutate(
              {
                letterId: letter.id,
                transition: open,
                body: payload,
                wasUnregistered: letter.registeredAt === null,
              },
              {
                onSuccess: (result) => {
                  close();
                  onDone?.(result);
                },
                onError: (error) => {
                  if (alreadyRegisteredNumber(error) !== null) {
                    toast.error(errorMessages[ErrorCode.LETTER_ALREADY_REGISTERED]);
                    close();
                  }
                },
              },
            );
          }}
          renderSection={(section, ctl) => {
            if (section.kind === 'registration') {
              return (
                <RegistrationSection
                  letter={letter}
                  ctl={ctl}
                  serverIssue={issue}
                  attempted={registrationMissing}
                />
              );
            }
            if (section.kind === 'confirm_actor') {
              return <ConfirmActorSection letter={letter} ctl={ctl} pickActor />;
            }
            if (section.kind === 'delivery_mail') {
              return <DeliveryMailSection letter={letter} ctl={ctl} />;
            }
            if (section.kind === 'delivery_other') {
              return <DeliveryOtherSection ctl={ctl} />;
            }
            return undefined;
          }}
        />
      ) : null}
      <LetterBlockedTransitionDialog
        transition={blocked}
        submitting={execute.isPending}
        onClose={close}
        onOverride={(transition, reason) =>
          execute.mutate(
            {
              letterId: letter.id,
              transition,
              body: { override: true, reason },
              wasUnregistered: letter.registeredAt === null,
            },
            {
              onSuccess: (result) => {
                close();
                onDone?.(result);
              },
            },
          )
        }
      />
    </>
  ) : null;

  return {
    run,
    dialog,
    isPending: execute.isPending,
    runningId: execute.isPending ? (execute.variables?.transition.id ?? null) : null,
  };
}
