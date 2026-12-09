import type { TransitionFormSectionKind } from '@nodus/contracts';

import type { PreviewKind } from '../../../../../shared/forms/builder/builder-host.js';
import { EMPTY_TIME_ENTRY } from '../../../../../shared/tasks/time-entry-fields.js';
import type { WindowDraft } from '../../../../../shared/workflow/transition-window/use-window-draft.js';

/** Вид превью системных полей в конструкторе окна кнопки (#496, #856). */
export const SYSTEM_PREVIEW: Readonly<Record<string, PreviewKind>> = {
  deadline: 'date',
  endDate: 'date',
  plannedMinutes: 'number',
  description: 'text',
  assignee: 'people',
};

/** Пустой черновик для превью блоков конструктора окна (ввод выключен). */
export const PREVIEW_DRAFT: WindowDraft = {
  fields: {
    description: '',
    deadline: null,
    endDate: null,
    assigneeId: null,
    plannedMinutes: null,
    customFields: {},
  },
  time: { ...EMPTY_TIME_ENTRY },
  resultText: '',
  files: [],
  messages: [],
  carried: [],
  carriedAttachments: [],
  comment: '',
  registration: null,
  deliveryMail: null,
  deliveryOther: null,
  confirmActor: null,
  projectComposition: null,
  projectCompositionSelection: null,
  projectCompositionMeta: null,
};

/** Вид превью блоков окна перехода/действия в каталоге конструктора. */
export const BLOCK_PREVIEW: Readonly<Record<TransitionFormSectionKind, PreviewKind>> = {
  fields: 'input',
  time: 'number',
  result: 'text',
  result_files: 'select',
  result_messages: 'select',
  comment: 'text',
  registration: 'select',
  delivery_mail: 'select',
  delivery_other: 'select',
  confirm_actor: 'select',
  project_composition: 'select',
  folder_tree_preview: 'select',
  starter_works: 'people',
  page_break: 'input',
};
