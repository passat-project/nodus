import type { EffectiveSection } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { TransitionWindowContext } from './window-context.js';

/** Пустой контекст превью окна: данные не нужны, разделы живые. */
export const PREVIEW_CONTEXT: TransitionWindowContext = {
  entityId: '',
  conversationId: null,
  currentStageName: '—',
  fields: {
    description: '',
    deadline: null,
    assigneeId: null,
    plannedMinutes: null,
    customFields: {},
  },
  spentMinutes: 0,
  lastResult: null,
  access: { canEdit: true, canLogTime: true, canCheck: true },
  submission: null,
  scope: 'entity',
  customFieldDefinitions: [],
  customFieldRefs: [],
};

/** Название раздела окна: своё из настроек блока (#496) или стандартное. */
export function sectionTitle(section: EffectiveSection): string {
  if (section.kind !== 'fields' && section.label?.trim()) return section.label;
  switch (section.kind) {
    case 'registration':
      return ui.automation.window.sections.registration;
    case 'fields':
      return ui.tasks.window.fieldsLabel;
    case 'time':
      return ui.tasks.window.timeLabel;
    case 'result':
      return ui.tasks.window.resultLabel;
    case 'result_files':
      return ui.tasks.window.filesLabel;
    case 'result_messages':
      return ui.tasks.window.messagesLabel;
    case 'comment':
      return ui.tasks.window.commentLabel;
    case 'delivery_mail':
      return ui.letters.outgoing.sendMailTitle;
    case 'delivery_other':
      return ui.letters.outgoing.sendMethodLabel;
    case 'confirm_actor':
      return ui.letters.outgoing.signMethodLabel;
    case 'project_composition':
      return ui.projectScheme.forms.compositionElement;
    case 'folder_tree_preview':
      return ui.projectScheme.forms.folderTreePreviewElement;
    case 'starter_works':
      return ui.projectScheme.forms.starterWorksElement;
    case 'page_break':
      return section.label || ui.projectScheme.forms.pageBreak;
  }
}

/** Подпись пропущенного обязательного раздела в строке ошибки 422. */
export function missingLabel(key: string): string {
  switch (key) {
    case 'comment':
      return ui.tasks.window.commentLabel;
    case 'result_messages':
      return ui.tasks.window.messagesLabel;
    case 'registration':
      return ui.automation.window.sections.registration;
    case 'delivery_mail':
      return ui.letters.outgoing.sendMailTitle;
    case 'delivery_other':
      return ui.letters.outgoing.sendMethodLabel;
    case 'confirm_actor':
      return ui.letters.outgoing.signMethodLabel;
    default:
      return key;
  }
}

/** Страница многостраничного окна перехода (#468): заголовок шага и его разделы. */
export interface WindowFormPage {
  label: string;
  items: EffectiveSection[];
}

/** Разбивает плоский список разделов окна перехода на страницы по разделителям `page_break`. */
export function splitWindowPages(
  sections: readonly EffectiveSection[],
  defaultFirstLabel: string,
): WindowFormPage[] {
  const pages: WindowFormPage[] = [{ label: defaultFirstLabel, items: [] }];
  for (const section of sections) {
    if (section.kind === 'page_break') {
      const label = section.label?.trim() || defaultFirstLabel;
      const current = pages[pages.length - 1];
      if (pages.length === 1 && current && current.items.length === 0) {
        current.label = label;
      } else {
        pages.push({ label, items: [] });
      }
      continue;
    }
    pages[pages.length - 1]?.items.push(section);
  }
  return pages;
}
