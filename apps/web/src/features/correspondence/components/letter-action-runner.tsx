import { useState } from 'react';
import type { LetterDetail, WorkflowAction } from '@nodus/contracts';
import { splitTransitionBlockers, ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../shared/custom-fields/queries.js';
import { BlockedTransitionDialog } from '../../../shared/workflow/transition-window/blocked-transition-dialog.js';
import {
  TransitionWindow,
  type WindowSource,
} from '../../../shared/workflow/transition-window/transition-window.js';
import { usePressLetterAction } from '../api/letters-mutations.js';
import { useLetterActions } from '../api/letters-queries.js';
import { letterWindowContextOf } from './letter-transition-runner.js';

/** Действие письма как источник окна — той же формы, что кнопка-переход. */
function windowSourceOf(action: WorkflowAction): WindowSource {
  return {
    id: action.id,
    name: action.name,
    form: action.form,
    ...(action.formPrefill ? { formPrefill: action.formPrefill } : {}),
    ...(action.stepInputs ? { stepInputs: action.stepInputs } : {}),
    validators: action.validators,
    blockedBy: action.blockedBy,
    canOverride: action.canOverride ?? false,
  };
}

/**
 * Действие письма без смены статуса (#633, аудит В1, #1453):
 * - окно или только вводные гейты → `TransitionWindow` с пробросом `override`;
 * - внешние блокеры без окна → `BlockedTransitionDialog` с деталями и обходом для админа;
 * - свободное действие → сразу на сервер.
 */
export function useLetterActionRunner(letter: LetterDetail | undefined) {
  const press = usePressLetterAction();
  const { data: actions } = useLetterActions(letter?.id ?? '', Boolean(letter));
  const { data: customFieldDefinitions = [] } = useCustomFieldDefinitions('letter');
  const [open, setOpen] = useState<WorkflowAction | null>(null);
  const [blocked, setBlocked] = useState<WorkflowAction | null>(null);

  function run(action: WorkflowAction) {
    if (!letter || press.isPending) return;
    press.reset();
    if (action.form || (action.stepInputs?.length ?? 0) > 0) {
      setOpen(action);
      return;
    }
    if (action.blockedBy.length > 0) {
      const { windowFixable, external } = splitTransitionBlockers(action.blockedBy, {
        canEdit: true,
        canLogTime: false,
        canCheck: false,
      });
      if (windowFixable.length > 0 && external.length === 0) setOpen(action);
      else setBlocked(action);
      return;
    }
    press.mutate({ letterId: letter.id, action, body: {} });
  }

  const close = () => {
    setOpen(null);
    setBlocked(null);
    press.reset();
  };

  const dialog = letter ? (
    <>
      {open ? (
        <TransitionWindow
          open
          mode="live"
          transition={windowSourceOf(open)}
          context={letterWindowContextOf(letter, customFieldDefinitions)}
          submitting={press.isPending}
          // Действие без смены статуса (#633): подтверждение — «Сохранить»,
          // а не повтор названия из заголовка окна; создание задачи — «Создать».
          {...(open.stepInputs?.some((d) => d.form !== null || d.rows)
            ? {}
            : { submitLabel: ui.common.save })}
          error={null}
          onCancel={close}
          onSubmit={(body, override) => {
            const payload = override ? { ...body, ...override } : body;
            press.mutate(
              { letterId: letter.id, action: open, body: payload },
              { onSuccess: close },
            );
          }}
        />
      ) : null}
      <BlockedTransitionDialog
        title={blocked?.name ?? null}
        reasons={blocked?.blockedBy ?? []}
        canOverride={blocked?.canOverride ?? false}
        submitting={press.isPending}
        onClose={close}
        onOverride={(reason) => {
          if (!blocked) return;
          press.mutate(
            { letterId: letter.id, action: blocked, body: { override: true, reason } },
            { onSuccess: close },
          );
        }}
      />
    </>
  ) : null;

  return {
    actions: actions ?? [],
    run,
    dialog,
    runningId: press.isPending ? (press.variables?.action.id ?? null) : null,
  };
}
