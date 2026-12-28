import type { ReactNode } from 'react';
import type {
  CustomFieldRef,
  EffectiveSection,
  LetterConfirmActorInput,
  LetterDeliveryMailInput,
  LetterDeliveryOtherInput,
  LetterRegistrationInput,
  ProjectCompositionInput,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { TimeEntryDraft } from '../../tasks/time-entry-fields.js';
import type { DraftFile, WindowDraft, WindowProjectCompositionMeta } from './use-window-draft.js';
import type { TransitionWindowContext, WindowFieldValues } from './window-context.js';
import { CommentSection } from './sections/comment-section.js';
import { FieldsSection } from './sections/fields-section.js';
import { ResultFilesSection } from './sections/result-files-section.js';
import { ResultMessagesSection } from './sections/result-messages-section.js';
import { ResultSection } from './sections/result-section.js';
import { TimeSection } from './sections/time-section.js';

/** Управление разделом, который рисует хост (`renderSection`, #55, #464): окно
 *  отдаёт блокировку и принимает итог ввода, форму держит хост. */
export interface WindowSectionControl {
  disabled: boolean;
  /** Ввод раздела «Регистрация»: валидный — значение, неполный — null. */
  setRegistration: (value: LetterRegistrationInput | null) => void;
  /** Ввод раздела «Отправка по почте» (#464). */
  setDeliveryMail: (value: LetterDeliveryMailInput | null) => void;
  /** Ввод раздела «Отправка иным способом» (#464). */
  setDeliveryOther: (value: LetterDeliveryOtherInput | null) => void;
  /** Ввод раздела «Подтверждение подписавшего» (#464). */
  setConfirmActor: (value: LetterConfirmActorInput | null) => void;
  /** Ввод раздела «Состав проекта» (#468). */
  setProjectComposition: (value: ProjectCompositionInput | null) => void;
  /** Управляемый выбор «Состава проекта» (переживает переходы между страницами). */
  projectCompositionSelection: unknown | null;
  setProjectCompositionSelection: (value: unknown | null) => void;
  setProjectCompositionMeta: (meta: WindowProjectCompositionMeta | null) => void;
}

/** Раздел, специфичный для сущности (регистрация/отправка/подпись письма):
 *  хост рисует сам, undefined — окно рисует свой (общий) раздел. */
export type RenderWindowSection = (
  section: EffectiveSection,
  ctl: WindowSectionControl,
) => ReactNode | undefined;

/** Всё, что нужно разделу окна: контекст, черновик и правки черновика. */
export interface WindowSectionApi {
  context: TransitionWindowContext;
  draft: WindowDraft;
  disabled: boolean;
  /** Первое пустое обязательное поле получает фокус (окно открылось). */
  focusResult?: boolean;
  focusComment?: boolean;
  setFields: (fields: WindowFieldValues) => void;
  /** Добавляет ссылки выбранных в окне значений пользовательских полей (W16-19). */
  addFieldRefs?: (refs: readonly CustomFieldRef[]) => void;
  setTime: (time: TimeEntryDraft) => void;
  setResultText: (text: string) => void;
  setComment: (text: string) => void;
  addFiles: (entries: DraftFile[]) => void;
  toggleFile: (messageId: string, attachmentId: string, messageFiles: DraftFile[]) => void;
  detachCarried: (
    messageId: string,
    allAttachmentIds: readonly string[],
    keep: DraftFile[],
  ) => void;
  removeDirectFile: (fileId: string) => void;
  toggleMessage: (messageId: string) => void;
  setRegistration: (value: LetterRegistrationInput | null) => void;
  setDeliveryMail: (value: LetterDeliveryMailInput | null) => void;
  setDeliveryOther: (value: LetterDeliveryOtherInput | null) => void;
  setConfirmActor: (value: LetterConfirmActorInput | null) => void;
  setProjectComposition: (value: ProjectCompositionInput | null) => void;
  setProjectCompositionSelection: (value: unknown | null) => void;
  setProjectCompositionMeta: (meta: WindowProjectCompositionMeta | null) => void;
  renderSection?: RenderWindowSection;
  /** Ключи, которые кнопка закрепит после нажатия, и её название (#496). */
  lockKeys?: readonly string[];
  /** Ключи обязательных полей гейта `fields_required` — помечаются `*` (#1441). */
  requiredFieldKeys?: ReadonlySet<string>;
  transitionName?: string;
}

/** Реестр разделов: вид → компонент. Исчерпывающий switch — новый вид
 *  раздела (#381 questions, #436 next_task, #464 delivery/confirm) ломает
 *  компиляцию, а не тихо исчезает из окна (закрытый реестр ADR-0020). */
export function WindowSection({
  section,
  api,
}: {
  section: EffectiveSection;
  api: WindowSectionApi;
}) {
  const custom = api.renderSection?.(section, {
    disabled: api.disabled,
    setRegistration: api.setRegistration,
    setDeliveryMail: api.setDeliveryMail,
    setDeliveryOther: api.setDeliveryOther,
    setConfirmActor: api.setConfirmActor,
    setProjectComposition: api.setProjectComposition,
    projectCompositionSelection: api.draft.projectCompositionSelection,
    setProjectCompositionSelection: api.setProjectCompositionSelection,
    setProjectCompositionMeta: api.setProjectCompositionMeta,
  });
  if (custom !== undefined) return custom;
  switch (section.kind) {
    case 'registration':
    case 'delivery_mail':
    case 'delivery_other':
    case 'confirm_actor':
      // Без хоста (предпросмотр редактора маршрутов) — состав раздела словами.
      return (
        <p className="rounded-[10px] border border-dashed border-border px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          {section.kind === 'registration'
            ? ui.automation.window.registrationHint
            : section.kind === 'delivery_mail'
              ? ui.letters.outgoing.sendMailTitle
              : section.kind === 'delivery_other'
                ? ui.letters.outgoing.sendMethodLabel
                : ui.letters.outgoing.signMethodLabel}
        </p>
      );
    case 'fields':
      return (
        <FieldsSection
          section={section}
          context={api.context}
          draft={api.draft}
          setFields={api.setFields}
          onAddFieldRefs={api.addFieldRefs}
          disabled={api.disabled}
          lockKeys={api.lockKeys}
          requiredFieldKeys={api.requiredFieldKeys}
          transitionName={api.transitionName}
        />
      );
    case 'time':
      return (
        <TimeSection
          section={section}
          draft={api.draft}
          setTime={api.setTime}
          disabled={api.disabled}
          spentMinutes={api.context.spentMinutes}
        />
      );
    case 'result':
      return (
        <ResultSection
          value={api.draft.resultText}
          onChange={api.setResultText}
          disabled={api.disabled}
          autoFocus={api.focusResult}
        />
      );
    case 'result_files':
      return (
        <ResultFilesSection
          section={section}
          conversationId={api.context.conversationId}
          draft={api.draft}
          addFiles={api.addFiles}
          toggleFile={api.toggleFile}
          detachCarried={api.detachCarried}
          removeDirectFile={api.removeDirectFile}
          disabled={api.disabled}
        />
      );
    case 'result_messages':
      return (
        <ResultMessagesSection
          conversationId={api.context.conversationId}
          draft={api.draft}
          toggleMessage={api.toggleMessage}
          disabled={api.disabled}
        />
      );
    case 'comment':
      return (
        <CommentSection
          label={section.label}
          value={api.draft.comment}
          onChange={api.setComment}
          disabled={api.disabled}
          required={section.required}
          autoFocus={api.focusComment}
        />
      );
    case 'project_composition':
    case 'folder_tree_preview':
    case 'starter_works':
      // В режиме предпросмотра хост не подключён — показываем информативную заглушку (#468).
      return (
        <p className="rounded-[10px] border border-dashed border-border px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          {section.kind === 'folder_tree_preview'
            ? ui.projectScheme.forms.folderTreePreviewHint
            : section.kind === 'starter_works'
              ? ui.projectScheme.forms.starterWorksHint
              : ui.projectScheme.forms.compositionHint}
        </p>
      );
    case 'page_break':
      return null;
  }
}
