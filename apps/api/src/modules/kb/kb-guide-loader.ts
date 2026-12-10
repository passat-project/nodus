import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kbPageKindSchema, kbSpaceIconSchema, kbSpaceToneSchema } from '@nodus/contracts';
import { z } from 'zod';

/**
 * Загрузчик системного руководства «Руководство по Nodus» из каталога `docs/guide/` (#1209).
 *
 * Вынесен в чистый модуль без Prisma/Nest, чтобы валидация манифеста, защита от
 * выхода за пределы каталога и сборка Markdown-дерева проверялись unit-тестами.
 */

/** Схема метаданных системной базы в `docs/guide/manifest.json`. */
const guideSpaceManifestSchema = z
  .object({
    id: z.uuid(),
    slug: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500),
    icon: kbSpaceIconSchema,
    tone: kbSpaceToneSchema,
  })
  .strict();

/** Схема одного узла дерева (папки или статьи) в `docs/guide/manifest.json`. */
const guideNodeManifestSchema = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    kind: kbPageKindSchema,
    title: z.string().trim().min(1).max(200),
    sortOrder: z.number().int().min(0),
    isPinned: z.boolean().default(false),
    file: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((node, ctx) => {
    if (node.kind === 'page' && !node.file) {
      ctx.addIssue({
        code: 'custom',
        path: ['file'],
        message: 'Page node must specify a markdown file path',
      });
    }
    if (node.kind === 'folder' && node.file) {
      ctx.addIssue({
        code: 'custom',
        path: ['file'],
        message: 'Folder node must not specify a markdown file path',
      });
    }
  });

/** Схема корневого манифеста `docs/guide/manifest.json`. */
const guideManifestSchema = z
  .object({
    space: guideSpaceManifestSchema,
    nodes: z.array(guideNodeManifestSchema).min(1),
  })
  .strict();

/** Готовый к синхронизации узел системного руководства с загруженным Markdown. */
export interface LoadedGuideNode {
  id: string;
  parentId: string | null;
  kind: 'folder' | 'page';
  title: string;
  sortOrder: number;
  isPinned: boolean;
  contentMarkdown: string;
}

/** Пакет системного руководства, прочитанный и проверенный с диска. */
export interface LoadedGuideBundle {
  space: z.infer<typeof guideSpaceManifestSchema>;
  nodes: LoadedGuideNode[];
}

/**
 * Находит каталог `docs/guide` относительно процесса (Docker `/app/docs/guide`)
 * или текущего файла в монорепозитории (`../../../../../docs/guide`).
 */
export function resolveGuideDirectory(overrideDir?: string): string | null {
  if (overrideDir) {
    const resolved = resolve(overrideDir);
    return existsSync(resolve(resolved, 'manifest.json')) ? resolved : null;
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(process.cwd(), 'docs', 'guide'),
    resolve(process.cwd(), '..', '..', 'docs', 'guide'),
    resolve(moduleDir, '..', '..', '..', '..', '..', '..', 'docs', 'guide'),
  ];
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, 'manifest.json'))) return candidate;
  }
  return null;
}

/**
 * Безопасно разрешает относительный путь статьи внутри каталога руководства,
 * отсекая абсолютные пути и выход через `..`.
 */
function resolveSafeGuideFile(guideDir: string, relativeFile: string): string {
  if (isAbsolute(relativeFile)) {
    throw new Error(`Guide file path must be relative: ${relativeFile}`);
  }
  const target = resolve(guideDir, relativeFile);
  const rel = relative(guideDir, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Guide file path escapes guide directory: ${relativeFile}`);
  }
  return target;
}

/**
 * Упорядочивает узлы топологически (родитель всегда раньше потомков), чтобы
 * создание записей с внешним ключом `parent_id` не падало в чистой БД.
 */
function orderNodesParentFirst(nodes: readonly LoadedGuideNode[]): LoadedGuideNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: LoadedGuideNode[] = [];

  const visit = (node: LoadedGuideNode): void => {
    if (visited.has(node.id)) return;
    if (visiting.has(node.id)) {
      throw new Error(`Cycle detected in guide manifest at node ${node.id}`);
    }
    visiting.add(node.id);
    if (node.parentId) {
      const parent = byId.get(node.parentId);
      if (!parent) {
        throw new Error(`Guide node ${node.id} references missing parent ${node.parentId}`);
      }
      visit(parent);
    }
    visiting.delete(node.id);
    visited.add(node.id);
    ordered.push(node);
  };

  for (const node of nodes) visit(node);
  return ordered;
}

/** Читает и валидирует `manifest.json` и все Markdown-статьи системного руководства. */
export function loadGuideBundle(guideDir: string): LoadedGuideBundle {
  const manifestPath = resolve(guideDir, 'manifest.json');
  const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
  const manifest = guideManifestSchema.parse(raw);

  const seenIds = new Set<string>();
  const loadedNodes: LoadedGuideNode[] = manifest.nodes.map((node) => {
    if (seenIds.has(node.id)) {
      throw new Error(`Duplicate guide node id: ${node.id}`);
    }
    seenIds.add(node.id);
    const contentMarkdown = node.file
      ? readFileSync(resolveSafeGuideFile(guideDir, node.file), 'utf8')
          .replace(/\r\n/g, '\n')
          .trim()
      : '';
    return {
      id: node.id,
      parentId: node.parentId,
      kind: node.kind,
      title: node.title,
      sortOrder: node.sortOrder,
      isPinned: node.isPinned,
      contentMarkdown,
    };
  });

  return {
    space: manifest.space,
    nodes: orderNodesParentFirst(loadedNodes),
  };
}
