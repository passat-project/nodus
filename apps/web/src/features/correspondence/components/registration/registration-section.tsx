import { useEffect, useMemo, useState } from 'react';
import type { LetterDetail, LetterRegistrationField } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { projectsAvailable } from '../../../../shared/api/projects-available.js';
import { useProjectsList } from '../../../../shared/api/projects-list.js';
import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { useReceiptMethods } from '../../api/letters-queries.js';
import { todayIso } from '../../lib/letter-format.js';
import {
  defaultReceiptMethodId,
  draftIssues,
  initialDraft,
  missingFields,
  registrationErrorText,
  registrationFieldLabel,
  registrationInputOf,
  registrationReasonText,
  type RegistrationDraft,
} from '../../lib/registration-draft.js';
import { MainDocumentSection } from './main-document-section.js';
import { RegistrationFields } from './registration-fields.js';
import { RegistrationSummary } from './registration-summary.js';

/**
 * Раздел «Регистрация» окна перехода карточки (#55, Р1): та же форма, что
 * в конвейере; окно получает актуальный ввод (`ctl.setRegistration`) при
 * монтировании, догрузке справочников, правках полей и выборе основного
 * документа. Ошибка сервера (422) подсвечивает незаполненные и проблемные поля.
 */
export function RegistrationSection({
  letter,
  ctl,
  serverIssue,
  attempted: attemptedProp = false,
}: {
  letter: LetterDetail;
  ctl: WindowSectionControl;
  serverIssue: { field: string; reason: string } | null;
  /** Признак 422-ответа сервера на секцию регистрации (в т.ч. `missing: ['registration']`). */
  attempted?: boolean;
}) {
  const { data: methods = [] } = useReceiptMethods();
  const { data: projectsData } = useProjectsList({ enabled: projectsAvailable('letters') });
  const [draft, setDraft] = useState<RegistrationDraft>(() => initialDraft(letter, methods));
  // Справочник мог прийти позже черновика — умолчание способа по источнику (Р14),
  // а при закрытом проекте всегда фиксируем `confidential: true` в отправляемом черновике (#2038).
  const value = useMemo(() => {
    const listedProject = draft.projectId
      ? projectsData?.items.find((p) => p.id === draft.projectId)
      : undefined;
    const isSecretProject =
      (listedProject?.visibility ??
        (letter.project?.id === draft.projectId ? letter.project?.visibility : undefined)) ===
      'secret';
    const nextReceiptMethodId =
      draft.receiptMethodId === null && methods.length > 0
        ? defaultReceiptMethodId(letter.source, methods)
        : draft.receiptMethodId;
    const nextConfidential = isSecretProject ? true : draft.confidential;
    if (nextReceiptMethodId === draft.receiptMethodId && nextConfidential === draft.confidential) {
      return draft;
    }
    return { ...draft, receiptMethodId: nextReceiptMethodId, confidential: nextConfidential };
  }, [draft, letter.project?.id, letter.project?.visibility, letter.source, methods, projectsData]);
  // Ключ выбранного основного документа — синхронизирует форму после клика по звёздочке.
  const mainDocumentId = letter.body.kind === 'document' ? letter.body.attachmentId : null;
  const { setRegistration } = ctl;

  // Синхронизируем ввод с окном перехода на монтировании, после догрузки справочника
  // способов поступления, при правках полей и после выбора основного документа.
  useEffect(() => {
    setRegistration(registrationInputOf(value, todayIso()));
  }, [setRegistration, value, mainDocumentId]);

  // Рамки полей — только ПОСЛЕ попытки регистрации (сервер вернул 422):
  // до попытки обязательность несут звёздочки, поля спокойны (28.10).
  const attempted = serverIssue !== null || attemptedProp;
  const invalidKeys: Partial<Record<LetterRegistrationField, string>> = {};
  let unmappedError: string | null = null;
  if (attempted) {
    for (const field of missingFields(value)) {
      invalidKeys[field] = registrationReasonText.required;
    }
    for (const issue of draftIssues(value, todayIso())) {
      invalidKeys[issue.field] = registrationReasonText[issue.reason];
    }
    if (serverIssue) {
      const text =
        registrationErrorText(serverIssue.field, serverIssue.reason) ?? ui.letters.form.invalid;
      if (serverIssue.field in registrationFieldLabel) {
        invalidKeys[serverIssue.field as LetterRegistrationField] = text;
      } else {
        unmappedError = text;
      }
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <RegistrationFields
        letter={letter}
        value={value}
        invalidKeys={invalidKeys}
        autoFocus
        onChange={setDraft}
      />
      <MainDocumentSection letter={letter} error={invalidKeys.mainDocument} />
      {unmappedError ? <p className="text-xs text-danger">{unmappedError}</p> : null}
      <RegistrationSummary letter={letter} />
    </div>
  );
}
