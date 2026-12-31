import { describe, expect, it } from 'vitest';

import {
  DESKTOP_BRIDGE_EVENTS,
  desktopUnreadBadgeSchema,
  downloadEntrySchema,
  downloadProgressEventSchema,
  downloadStartedEventSchema,
  openLetterEventSchema,
  openUrlEventSchema,
  popupAvoidRectSchema,
  popupDiagnosticSchema,
  popupPayloadSchema,
  shellFocusEventSchema,
  systemActivityEventSchema,
} from './desktop-bridge.schema.js';

/** Протокол моста оболочки (#618, #1358): цель попапа — ровно одна (беседа
 *  или письмо), события загрузок (старт/прогресс/финиш) валидируют схему. */

const CONVERSATION_ID = '11111111-1111-4111-8111-111111111111';
const LETTER_ID = '22222222-2222-4222-8222-222222222222';

const base = {
  id: 'n1',
  title: 'Автор',
  preview: 'текст',
  urgent: false,
  canReply: true,
};

describe('popupPayloadSchema (#618)', () => {
  it('беседа без письма — валидна (обратная совместимость чата)', () => {
    const parsed = popupPayloadSchema.safeParse({ ...base, conversationId: CONVERSATION_ID });
    expect(parsed.success).toBe(true);
  });

  it('messageSeq — seq сообщения для гашения по watermark (#771)', () => {
    const parsed = popupPayloadSchema.safeParse({
      ...base,
      conversationId: CONVERSATION_ID,
      messageSeq: 42,
    });
    expect(parsed.success && parsed.data.messageSeq).toBe(42);
    expect(
      popupPayloadSchema.safeParse({
        ...base,
        conversationId: CONVERSATION_ID,
        messageSeq: -1,
      }).success,
    ).toBe(false);
  });

  it('письмо без беседы — валидно (Поступило письмо)', () => {
    const parsed = popupPayloadSchema.safeParse({
      ...base,
      letterId: LETTER_ID,
      canReply: false,
    });
    expect(parsed.success).toBe(true);
  });

  it('обе цели или ни одной — невалидны (ровно одна)', () => {
    expect(
      popupPayloadSchema.safeParse({
        ...base,
        conversationId: CONVERSATION_ID,
        letterId: LETTER_ID,
      }).success,
    ).toBe(false);
    expect(popupPayloadSchema.safeParse(base).success).toBe(false);
  });

  it('priority принимает urgent/high/medium и опционален для старой оболочки (#1624)', () => {
    for (const priority of ['urgent', 'high', 'medium'] as const) {
      const parsed = popupPayloadSchema.safeParse({
        ...base,
        conversationId: CONVERSATION_ID,
        priority,
      });
      expect(parsed.success && parsed.data.priority).toBe(priority);
    }
    expect(
      popupPayloadSchema.safeParse({
        ...base,
        conversationId: CONVERSATION_ID,
        priority: 'low',
      }).success,
    ).toBe(false);
  });
});

describe('popupAvoidRectSchema (#1502)', () => {
  it('принимает валидный прямоугольник компоузера с dpr и отклоняет вырожденный/мусор', () => {
    expect(
      popupAvoidRectSchema.safeParse({
        left: 900,
        top: 820,
        right: 1260,
        bottom: 890,
        dpr: 1.25,
      }).success,
    ).toBe(true);
    expect(
      popupAvoidRectSchema.safeParse({ left: 100, top: 200, right: 100, bottom: 250, dpr: 1 })
        .success,
    ).toBe(false);
    expect(
      popupAvoidRectSchema.safeParse({ left: 100, top: 250, right: 200, bottom: 200, dpr: 1 })
        .success,
    ).toBe(false);
    expect(
      popupAvoidRectSchema.safeParse({ left: 0, top: 0, right: 100, bottom: 50, dpr: 0 }).success,
    ).toBe(false);
    expect(
      popupAvoidRectSchema.safeParse({ left: Number.NaN, top: 0, right: 100, bottom: 50, dpr: 1 })
        .success,
    ).toBe(false);
  });
});

describe('desktopUnreadBadgeSchema (#1425, #2081)', () => {
  it('принимает urgent, important и normal с положительным счётчиком', () => {
    expect(desktopUnreadBadgeSchema.safeParse({ count: 1, priority: 'urgent' }).success).toBe(true);
    expect(desktopUnreadBadgeSchema.safeParse({ count: 42, priority: 'important' }).success).toBe(
      true,
    );
    expect(desktopUnreadBadgeSchema.safeParse({ count: 5, priority: 'normal' }).success).toBe(true);
    expect(desktopUnreadBadgeSchema.safeParse({ count: 0, priority: 'important' }).success).toBe(
      false,
    );
    expect(desktopUnreadBadgeSchema.safeParse({ count: -1, priority: 'urgent' }).success).toBe(
      false,
    );
    expect(desktopUnreadBadgeSchema.safeParse({ count: 5, priority: 'quiet' }).success).toBe(false);
    expect(desktopUnreadBadgeSchema.safeParse({ count: 1.5, priority: 'important' }).success).toBe(
      false,
    );
  });
});

describe('openLetterEventSchema (#618)', () => {
  it('letterId-uuid — валиден, мусор — нет', () => {
    expect(openLetterEventSchema.safeParse({ letterId: LETTER_ID }).success).toBe(true);
    expect(openLetterEventSchema.safeParse({ letterId: 'not-a-uuid' }).success).toBe(false);
    expect(DESKTOP_BRIDGE_EVENTS.openLetter).toBe('open-letter');
  });
});

describe('shellFocusEventSchema (#770)', () => {
  it('фокус/свёрнутость — строгий boolean, событие в каталоге', () => {
    expect(shellFocusEventSchema.safeParse({ focused: true }).success).toBe(true);
    expect(shellFocusEventSchema.safeParse({ focused: false }).success).toBe(true);
    expect(shellFocusEventSchema.safeParse({ focused: 'да' }).success).toBe(false);
    expect(shellFocusEventSchema.safeParse({}).success).toBe(false);
    expect(DESKTOP_BRIDGE_EVENTS.shellFocus).toBe('shell-focus');
  });
});

describe('systemActivityEventSchema (#1316)', () => {
  it('системная активность ПК — строгий boolean, событие в каталоге', () => {
    expect(systemActivityEventSchema.safeParse({ active: true }).success).toBe(true);
    expect(systemActivityEventSchema.safeParse({ active: false }).success).toBe(true);
    expect(systemActivityEventSchema.safeParse({ active: 1 }).success).toBe(false);
    expect(systemActivityEventSchema.safeParse({}).success).toBe(false);
    expect(DESKTOP_BRIDGE_EVENTS.systemActivity).toBe('system-activity');
  });
});

describe('openUrlEventSchema (#1126)', () => {
  it('путь с запросом — валиден; полный адрес, чужой origin, //host и /api/ — нет', () => {
    expect(openUrlEventSchema.safeParse({ url: '/chat' }).success).toBe(true);
    expect(
      openUrlEventSchema.safeParse({
        url: `/chat/${CONVERSATION_ID}?tab=tasks&message=n1`,
      }).success,
    ).toBe(true);
    expect(openUrlEventSchema.safeParse({ url: 'https://evil.example/chat' }).success).toBe(false);
    expect(openUrlEventSchema.safeParse({ url: '//evil.example/chat' }).success).toBe(false);
    expect(openUrlEventSchema.safeParse({ url: '/\\evil.example/chat' }).success).toBe(false);
    expect(openUrlEventSchema.safeParse({ url: '/api/v1/users' }).success).toBe(false);
    expect(openUrlEventSchema.safeParse({ url: '/chat a' }).success).toBe(false);
    expect(openUrlEventSchema.safeParse({ url: '' }).success).toBe(false);
    expect(DESKTOP_BRIDGE_EVENTS.openUrl).toBe('open-url');
  });
});

describe('downloadEntrySchema (#1038)', () => {
  const entry = {
    id: '33333333-3333-4333-8333-333333333333',
    fileName: 'Смета.xlsx',
    path: 'C:\\Users\\u\\Downloads\\Смета.xlsx',
    success: true,
    finishedAtMs: 1_764_000_000_000,
  };

  it('валидная запись реестра проходит (с размером файла и без него)', () => {
    expect(downloadEntrySchema.safeParse(entry).success).toBe(true);
    expect(downloadEntrySchema.safeParse({ ...entry, sizeBytes: 151_552 }).success).toBe(true);
    expect(downloadEntrySchema.safeParse({ ...entry, sizeBytes: -1 }).success).toBe(false);
  });

  it('пустой путь допустим — неуспех без пути от WebView2', () => {
    expect(downloadEntrySchema.safeParse({ ...entry, path: '', success: false }).success).toBe(
      true,
    );
  });

  it('мусорный id/имя/время/успех — невалидны', () => {
    expect(downloadEntrySchema.safeParse({ ...entry, id: 'not-a-uuid' }).success).toBe(false);
    expect(downloadEntrySchema.safeParse({ ...entry, fileName: '' }).success).toBe(false);
    expect(downloadEntrySchema.safeParse({ ...entry, fileName: 'x'.repeat(256) }).success).toBe(
      false,
    );
    expect(downloadEntrySchema.safeParse({ ...entry, finishedAtMs: -1 }).success).toBe(false);
    expect(downloadEntrySchema.safeParse({ ...entry, finishedAtMs: 1.5 }).success).toBe(false);
    expect(downloadEntrySchema.safeParse({ ...entry, success: 'да' }).success).toBe(false);
  });

  it('события старта, прогресса и завершения загрузки — в каталоге и валидируются (#1358)', () => {
    expect(DESKTOP_BRIDGE_EVENTS.downloadStarted).toBe('download-started');
    expect(DESKTOP_BRIDGE_EVENTS.downloadProgress).toBe('download-progress');
    expect(DESKTOP_BRIDGE_EVENTS.downloadFinished).toBe('download-finished');
    expect(
      downloadStartedEventSchema.safeParse({ id: entry.id, fileName: 'Смета.xlsx' }).success,
    ).toBe(true);
    expect(downloadStartedEventSchema.safeParse({ id: 'bad', fileName: 'a.pdf' }).success).toBe(
      false,
    );
    expect(downloadStartedEventSchema.safeParse({ id: entry.id, fileName: '   ' }).success).toBe(
      false,
    );
    expect(downloadProgressEventSchema.safeParse({ id: entry.id, percent: 64 }).success).toBe(true);
    expect(downloadProgressEventSchema.safeParse({ id: entry.id, percent: 101 }).success).toBe(
      false,
    );
    expect(downloadProgressEventSchema.safeParse({ id: entry.id, percent: -1 }).success).toBe(
      false,
    );
  });
});

describe('popupDiagnosticSchema (#811)', () => {
  it('id/код причины — валидно; неизвестная причина и чужие типы — нет', () => {
    expect(
      popupDiagnosticSchema.safeParse({
        messageId: 'm1',
        conversationId: CONVERSATION_ID,
        reason: 'looking',
      }).success,
    ).toBe(true);
    expect(
      popupDiagnosticSchema.safeParse({
        messageId: null,
        conversationId: null,
        reason: 'rejected',
        detail: 'title_empty',
      }).success,
    ).toBe(true);
    expect(
      popupDiagnosticSchema.safeParse({
        messageId: null,
        conversationId: null,
        reason: 'read',
      }).success,
    ).toBe(true);
    expect(
      popupDiagnosticSchema.safeParse({
        messageId: null,
        conversationId: null,
        reason: 'unknown\n',
      }).success,
    ).toBe(false);
    expect(
      popupDiagnosticSchema.safeParse({ messageId: 42, conversationId: null, reason: 'sent' })
        .success,
    ).toBe(false);
  });
});
