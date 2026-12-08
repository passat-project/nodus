import { createHash } from 'node:crypto';

import { gitOut } from './prod-deploy-io.mjs';

/**
 * Файлы каталога сборки, не попадающие в Docker-образ (доки, unit-тесты):
 * их правка не должна менять content-hash и перезапускать БД/OCR на проде.
 */
const IGNORED_PATH_RE = /(?:^|\/)(?:[^/]+\.md|test_[^/]+\.py)$/i;

/**
 * Content-hash тег инфраструктурного образа (#1324): `infra-<24 hex>`.
 * Считает SHA-256 по git-объектам (`ls-tree -r -z`: режим, blob SHA и путь)
 * каталога `infra/postgres` или `infra/ocr` без доков и unit-тестов —
 * детерминирован между Windows/Linux и не триггерит ребилд БД при правке README.
 */
export function computeInfraImageTag({ repoDir, treeish = 'HEAD', dir }) {
  if (!/^infra\/(postgres|ocr)$/.test(dir)) {
    throw new Error(`infra-image-tag: недопустимый каталог «${dir}»`);
  }
  if (typeof treeish !== 'string' || treeish.length === 0 || treeish.startsWith('-')) {
    throw new Error(`infra-image-tag: недопустимый treeish «${treeish}»`);
  }
  let tree;
  try {
    tree = gitOut(repoDir, ['rev-parse', '--verify', '--end-of-options', `${treeish}:${dir}`]);
  } catch (error) {
    throw new Error(`infra-image-tag: нет ${treeish}:${dir} в git`, { cause: error });
  }
  const type = gitOut(repoDir, ['cat-file', '-t', tree]);
  if (type !== 'tree') {
    throw new Error(`infra-image-tag: ${treeish}:${dir} — не tree-объект (${type})`);
  }
  const raw = gitOut(repoDir, ['ls-tree', '-r', '-z', tree]);
  const entries = raw
    .split('\0')
    .filter(Boolean)
    .filter((entry) => {
      const tab = entry.indexOf('\t');
      const relPath = tab >= 0 ? entry.slice(tab + 1) : '';
      return !IGNORED_PATH_RE.test(relPath);
    })
    .sort();
  if (!entries.some((entry) => entry.endsWith('\tDockerfile'))) {
    throw new Error(`infra-image-tag: в ${treeish}:${dir} не найден Dockerfile`);
  }
  const digest = createHash('sha256').update(entries.join('\0')).digest('hex');
  return `infra-${digest.slice(0, 24)}`;
}
