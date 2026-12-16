import type { MessageAttachment, MessageTextFormat } from '@nodus/contracts';

import type { DraftMention } from './composer-mention-registry.js';
import type { ReplyDraft } from './reply-snapshot.js';

/** Типы и пустое состояние черновика композера (вынесены из chat-drafts.ts по I5). */

export interface PendingAttachment {
  localId: string;
  fileName: string;
  mime: string;
  size: number;
  /** 0..1 — для кольца/бара прогресса. */
  progress: number;
  /** `processing` — тело уже принято сервером, но ответа ещё нет: сервер
   *  стримит файл в хранилище и пишет строки БД (#717). Отдельное состояние,
   *  чтобы окно объясняло паузу, а не выглядело залипшим на 100%. */
  status: 'uploading' | 'processing' | 'ready' | 'error';
  /** Заполняется по завершении загрузки (attachmentIds отправки). */
  attachment: MessageAttachment | null;
  /** Превью трей (локальный objectURL изображения). */
  objectUrl: string | null;
}

export interface EditDraft {
  messageId: string;
  originalText: string;
  /** Формат исходного сообщения для чистого превью баннера правки (#720). */
  originalTextFormat?: MessageTextFormat;
  /** Вложения правимого сообщения на момент входа в правку (#188): отличить
   *  строки сообщения (крестик — локальный detach) от новых загрузок
   *  (крестик — отмена на сервере). */
  originalIds: string[];
  /** Осознанная правка с колокольчиком «Уведомить прочитавших» (#1624):
   *  по умолчанию false (тихая правка); сбрасывается при выходе/отмене. */
  notifyReaders?: boolean;
}

export interface ChatDraft {
  /** ВИДИМЫЙ текст поля (#228): просто ИМЯ сотрудника в месте чипа —
   *  каретка/клики нативны; wire-токены пересобираются на отправке. */
  text: string;
  /** Привязки чипов-упоминаний к диапазонам display-текста (#228). */
  mentions: DraftMention[];
  reply: ReplyDraft | null;
  edit: EditDraft | null;
  /** Текст композера до входа в режим правки — восстанавливается отменой. */
  preEditText: string | null;
  /** Реестр упоминаний до входа в правку — восстанавливается отменой (#228). */
  preEditMentions: DraftMention[] | null;
  attachments: PendingAttachment[];
  /** «Важное» (#177, ревизия 05.10): клик молнии — простой тоггл.
   *  Сессионное состояние — НЕ персистится (после перезагрузки молния
   *  выключена: случайного важного нет). */
  urgent: boolean;
}

export const EMPTY_DRAFT: ChatDraft = {
  text: '',
  mentions: [],
  reply: null,
  edit: null,
  preEditText: null,
  preEditMentions: null,
  attachments: [],
  urgent: false,
};
