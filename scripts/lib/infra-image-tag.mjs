import { execFileSync } from 'node:child_process';

/**
 * Content-hash тег инфраструктурного образа (#1324): `infra-<24 hex>`.
 * Git tree-объект каталога (`infra/postgres`, `infra/ocr`) — уже
 * content-addressed хеш путей, режимов и содержимого файлов. Одинаковый
 * Dockerfile/скрипты дают одинаковый тег на любом релизе, поэтому
 * `docker compose up -d` не пересоздаёт контейнер.
 */
export function computeInfraImageTag({ repoDir, treeish = 'HEAD', dir }) {
  if (!/^infra\/(postgres|ocr)$/.test(dir)) {
    throw new Error(`infra-image-tag: недопустимый каталог «${dir}»`);
  }
  let tree;
  try {
    tree = execFileSync('git', ['-C', repoDir, 'rev-parse', `${treeish}:${dir}`], {
      encoding: 'utf8',
    }).trim();
  } catch (error) {
    throw new Error(`infra-image-tag: нет ${treeish}:${dir} в git`, { cause: error });
  }
  const type = execFileSync('git', ['-C', repoDir, 'cat-file', '-t', tree], {
    encoding: 'utf8',
  }).trim();
  if (type !== 'tree') {
    throw new Error(`infra-image-tag: ${treeish}:${dir} — не tree-объект (${type})`);
  }
  return `infra-${tree.slice(0, 24)}`;
}
