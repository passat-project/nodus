import { execFileSync } from 'node:child_process';

/**
 * Content-hash тег инфраструктурного образа (#1324): `infra-<16 hex>`.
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
  if (!/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new Error(`infra-image-tag: git вернул не tree-объект для ${treeish}:${dir}`);
  }
  return `infra-${tree.slice(0, 16)}`;
}
