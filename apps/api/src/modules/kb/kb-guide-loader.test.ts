import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { loadGuideBundle, resolveGuideDirectory } from './kb-guide-loader.js';

/**
 * Юнит-тесты загрузчика `docs/guide/` (#1209):
 * топологический порядок дерева, валидация манифеста, защита от path traversal и циклов.
 */

const SPACE_ID = '00000000-0000-4000-8000-00000000b001';
const FOLDER_ID = '00000000-0000-4000-8000-00000000b101';
const PAGE_ID = '00000000-0000-4000-8000-00000000b102';

describe('kb-guide-loader: загрузка и безопасность docs/guide/', () => {
  it('находит и загружает реальный каталог docs/guide/ в топологическом порядке', () => {
    const dir = resolveGuideDirectory();
    expect(dir).not.toBeNull();
    const bundle = loadGuideBundle(dir!);

    expect(bundle.space.id).toBe(SPACE_ID);
    expect(bundle.nodes.length).toBeGreaterThanOrEqual(6);

    // Родитель обязан идти в массиве раньше любого своего потомка.
    const seen = new Set<string>();
    for (const node of bundle.nodes) {
      if (node.parentId) expect(seen.has(node.parentId)).toBe(true);
      seen.add(node.id);
      if (node.kind === 'page') expect(node.contentMarkdown.length).toBeGreaterThan(20);
    }
  });

  it('находит docs/guide/ через fallback от moduleDir, даже если process.cwd() вне репозитория', () => {
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(tmpdir());
    try {
      const dir = resolveGuideDirectory();
      expect(dir).not.toBeNull();
      expect(dir?.replaceAll('\\', '/')).toMatch(/\/docs\/guide$/);
    } finally {
      spy.mockRestore();
    }
  });

  it('отклоняет path traversal (../) в manifest.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-guide-test-'));
    try {
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          space: {
            id: SPACE_ID,
            slug: 'guide',
            name: 'Guide',
            description: '',
            icon: 'book-open',
            tone: 1,
          },
          nodes: [
            {
              id: PAGE_ID,
              parentId: null,
              kind: 'page',
              title: 'Побег',
              sortOrder: 0,
              isPinned: false,
              file: '../secret.md',
            },
          ],
        }),
      );
      expect(() => loadGuideBundle(dir)).toThrow(/escapes guide directory/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('отклоняет цикл родителей в manifest.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-guide-cycle-'));
    try {
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          space: {
            id: SPACE_ID,
            slug: 'guide',
            name: 'Guide',
            description: '',
            icon: 'book-open',
            tone: 1,
          },
          nodes: [
            {
              id: FOLDER_ID,
              parentId: PAGE_ID,
              kind: 'folder',
              title: 'A',
              sortOrder: 0,
              isPinned: false,
            },
            {
              id: PAGE_ID,
              parentId: FOLDER_ID,
              kind: 'folder',
              title: 'B',
              sortOrder: 1,
              isPinned: false,
            },
          ],
        }),
      );
      expect(() => loadGuideBundle(dir)).toThrow(/Cycle detected/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
