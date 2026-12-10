import { z } from 'zod';

/**
 * Базовые константы и перечисления модуля «База знаний» (#1208, ADR-0059).
 *
 * Закрытые множества описывают системное поведение (вид базы, режим доступа,
 * вид узла дерева, статус публикации), поэтому живут в контрактах, а не в
 * справочниках (I15).
 */

/** Технические пределы сущностей модуля «База знаний». */
export const KB_LIMITS = {
  spaceNameMax: 120,
  spaceDescriptionMax: 500,
  spaceSlugMax: 80,
  pageTitleMax: 200,
  /** Максимальный размер Markdown-тела статьи (500 КБ текста). */
  pageContentMax: 500_000,
  changeNoteMax: 300,
  /** Потолок глубины вложенности дерева папок и страниц. */
  treeMaxDepth: 12,
  /** Потолок числа узлов в одной базе знаний. */
  spaceMaxPages: 2_000,
  /** Максимальный размер одного файла/изображения статьи (25 МБ). */
  fileMaxBytes: 25 * 1024 * 1024,
  /** Максимум привязанных файлов к одной статье. */
  pageMaxFiles: 100,
  /** Максимум правил доступа в одной корпоративной базе. */
  spaceMaxAccessRules: 200,
  /** Минимальная длина поискового запроса внутри базы. */
  searchQueryMin: 2,
  searchQueryMax: 200,
  searchLimitMax: 50,
} as const;

/** Закрытый набор значков для карточек баз знаний (имена иконок lucide-react). */
export const KB_SPACE_ICONS = [
  'book-open',
  'compass',
  'layers',
  'shield-check',
  'building-2',
  'folder-kanban',
  'wrench',
  'file-text',
  'graduation-cap',
  'sparkles',
  'briefcase',
  'cpu',
] as const;

/** Схема значка базы знаний. */
export const kbSpaceIconSchema = z.enum(KB_SPACE_ICONS);
export type KbSpaceIcon = z.infer<typeof kbSpaceIconSchema>;

/** Категориальный тон базы знаний (привязан к `--chart-1..6`, nodus-ui-style). */
export const kbSpaceToneSchema = z.number().int().min(1).max(6);
export type KbSpaceTone = z.infer<typeof kbSpaceToneSchema>;

/** Вид базы знаний: корпоративная или проектная (1-к-1 с проектом). */
export const kbSpaceKindSchema = z.enum(['corporate', 'project']);
export type KbSpaceKind = z.infer<typeof kbSpaceKindSchema>;

/** Режим доступа корпоративной базы: всем сотрудникам или выбранным субъектам. */
export const kbAccessModeSchema = z.enum(['all', 'restricted']);
export type KbAccessMode = z.infer<typeof kbAccessModeSchema>;

/** Режим редактирования проектной базы: участники проекта или только руководство. */
export const kbProjectEditModeSchema = z.enum(['participants', 'managers']);
export type KbProjectEditMode = z.infer<typeof kbProjectEditModeSchema>;

/** Тип субъекта в правиле доступа корпоративной базы знаний. */
export const kbAccessSubjectKindSchema = z.enum(['role', 'department', 'user']);
export type KbAccessSubjectKind = z.infer<typeof kbAccessSubjectKindSchema>;

/** Уровень доступа, выдаваемый правилом корпоративной базы знаний. */
export const kbAccessLevelSchema = z.enum(['read', 'edit']);
export type KbAccessLevel = z.infer<typeof kbAccessLevelSchema>;

/** Вид узла в дереве базы знаний: папка-раздел или статья. */
export const kbPageKindSchema = z.enum(['folder', 'page']);
export type KbPageKind = z.infer<typeof kbPageKindSchema>;

/** Статус публикации узла дерева (папка не может быть в статусе `draft`). */
export const kbPageStatusSchema = z.enum(['draft', 'published', 'archived']);
export type KbPageStatus = z.infer<typeof kbPageStatusSchema>;

/** Статусы, допустимые при обычной правке через `PATCH /kb/pages/:id`. */
export const kbPageMutableStatusSchema = z.enum(['draft', 'published']);
export type KbPageMutableStatus = z.infer<typeof kbPageMutableStatusSchema>;

/** Вид выноски-подсказки в Markdown (GitHub Alerts `[!NOTE|TIP|IMPORTANT|WARNING]`). */
export const kbCalloutKindSchema = z.enum(['note', 'tip', 'important', 'warning']);
export type KbCalloutKind = z.infer<typeof kbCalloutKindSchema>;

/** Префикс стабильной внутренней ссылки на файл хранилища внутри Markdown. */
export const KB_FILE_TOKEN_PREFIX = 'nodus-file://';

/** Фиксированный ID системной базы знаний «Руководство по Nodus» (#1209). */
export const KB_SYSTEM_GUIDE_SPACE_ID = '00000000-0000-4000-8000-00000000b001';

/** Фиксированный slug системной базы знаний «Руководство по Nodus» (#1209). */
export const KB_SYSTEM_GUIDE_SLUG = 'rukovodstvo-po-nodus';

/** Причина режима «только чтение» для базы знаний. */
export const kbReadOnlyReasonSchema = z.enum([
  'no_edit_access',
  'space_archived',
  'project_archived',
  'system_managed',
]);
export type KbReadOnlyReason = z.infer<typeof kbReadOnlyReasonSchema>;
