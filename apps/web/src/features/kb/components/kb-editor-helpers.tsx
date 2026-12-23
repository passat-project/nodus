import { AlertTriangle, Check, Save, X } from 'lucide-react';
import {
  ErrorCode,
  KB_FILE_TOKEN_PREFIX,
  KB_LIMITS,
  ui,
  type KbPageAttachment,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';

import { ApiError } from '../../../shared/api-client.js';
import { escapeLeadingPlusListLines } from '../../../shared/rich-text/rich-text-markdown-escape.js';

const t = ui.kb;

/**
 * Утилиты работы с токенами файлов `nodus-file://` и баннер конфликта версий редактора (#1208).
 * Вынесены из `kb-editor.tsx` по правилу I5 (≤ 300 строк).
 */

/** Данные о конфликте версий (409 KB_VERSION_CONFLICT) при сохранении статьи. */
export interface KbVersionConflictInfo {
  currentVersion: number;
  updatedBy: string | null;
}

/**
 * Подменяет стабильные маркеры `nodus-file://<id>` на подписанные URL для показа картинок
 * внутри визуального редактора Tiptap.
 */
export function hydrateKbFileUrls(
  markdown: string,
  attachments: readonly KbPageAttachment[],
): string {
  if (!markdown || attachments.length === 0) return markdown;
  const byToken = new Map(attachments.map((item) => [item.token, item.url]));
  return markdown.replace(/nodus-file:\/\/[0-9a-f-]{36}/gi, (token) => byToken.get(token) ?? token);
}

/**
 * Возвращает подписанные URL обратно в канонические токены `nodus-file://<id>` перед
 * сохранением Markdown в БД, чтобы ссылки на изображения никогда не протухали.
 */
export function normalizeKbFileUrls(
  markdown: string,
  attachments: readonly KbPageAttachment[],
): string {
  if (!markdown) return markdown;
  let result = markdown;
  for (const item of attachments) {
    if (result.includes(item.url)) {
      result = result.split(item.url).join(item.token);
    }
  }
  return result.replace(
    /\/api\/v1\/files\/([0-9a-f-]{36})\/content(?:\?[^\s)"]*)?/gi,
    (_m, fileId: string) => `${KB_FILE_TOKEN_PREFIX}${fileId}`,
  );
}

/** Подготавливает Markdown статьи к загрузке в визуальный редактор: URL вложений + ведущий `+ ` текстом (#1790). */
export function hydrateKbEditorMarkdown(
  markdown: string,
  attachments: readonly KbPageAttachment[],
): string {
  return escapeLeadingPlusListLines(hydrateKbFileUrls(markdown, attachments));
}

/** Сериализует Markdown статьи из визуального редактора: ведущий `+ ` экранируется, URL возвращаются в токены (#1790). */
export function normalizeKbEditorMarkdown(
  markdown: string,
  attachments: readonly KbPageAttachment[],
): string {
  return normalizeKbFileUrls(escapeLeadingPlusListLines(markdown), attachments);
}

/** Баннер разрешения конфликта версий статьи (409 KB_VERSION_CONFLICT). */
export function KbVersionConflictBanner({
  conflict,
  saving,
  onLoadFresh,
  onOverwrite,
}: {
  conflict: KbVersionConflictInfo;
  saving: boolean;
  onLoadFresh: () => void;
  onOverwrite: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning bg-warning-soft px-4 py-2.5 text-sm">
      <div className="flex items-center gap-2 text-foreground">
        <AlertTriangle className="size-4 shrink-0 text-warning" />
        <div>
          <span className="font-medium">{t.versionConflictTitle}</span>
          {conflict.updatedBy ? ` (${conflict.updatedBy}, v${conflict.currentVersion})` : null}
          <span className="ml-2 text-muted-foreground">{t.versionConflictHint}</span>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onLoadFresh}>
          {t.loadFreshVersion}
        </Button>
        <Button type="button" size="sm" disabled={saving} onClick={onOverwrite}>
          {t.overwriteVersion}
        </Button>
      </div>
    </div>
  );
}

/** Однострочная нижняя панель сохранения статьи БЗ: комментарий к версии, статус и кнопки. */
export function KbEditorFooter({
  changeNote,
  onChangeNote,
  saving,
  isDirty,
  canSave,
  onCancel,
  onSave,
}: {
  changeNote: string;
  onChangeNote: (value: string) => void;
  saving: boolean;
  isDirty: boolean;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex h-12 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2.5 border-t border-border bg-card px-4">
      <Input
        value={changeNote}
        maxLength={KB_LIMITS.changeNoteMax}
        onChange={(event) => onChangeNote(event.target.value)}
        placeholder={t.changeNotePlaceholder}
        className="h-8 min-w-0 flex-1 max-w-xs text-xs"
      />
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {saving ? t.saving : isDirty ? t.unsaved : t.saved}
        </span>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          <X className="mr-1 size-3.5" />
          {ui.common.cancel}
        </Button>
        <Button type="button" size="sm" disabled={saving || !canSave} onClick={onSave}>
          {saving ? <Check className="mr-1 size-3.5" /> : <Save className="mr-1 size-3.5" />}
          {t.save}
        </Button>
      </div>
    </div>
  );
}

/** Извлекает данные конфликта версий (409 `KB_VERSION_CONFLICT`) из ошибки сохранения статьи. */
export function parseKbVersionConflict(
  error: unknown,
  fallbackVersion: number,
): KbVersionConflictInfo | null {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.KB_VERSION_CONFLICT) return null;
  return {
    currentVersion: Number(error.details?.currentVersion ?? fallbackVersion + 1),
    updatedBy: typeof error.details?.updatedBy === 'string' ? error.details.updatedBy : null,
  };
}
