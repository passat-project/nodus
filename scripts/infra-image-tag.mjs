#!/usr/bin/env node
// Тег инфраструктурного образа из git-tree (#1324): одинаковый Dockerfile и
// файлы каталога → одинаковый `infra-…` на любом релизе. Рабочее дерево не
// трогается: читаем blobs из тега/коммита.
//   node scripts/infra-image-tag.mjs --tree v0.25.0 --dir infra/postgres

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { computeInfraImageTag } from './lib/infra-image-tag.mjs';

const repoDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function arg(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

const treeish = arg('tree') ?? 'HEAD';
const dir = arg('dir');
if (!dir) {
  console.error('infra-image-tag: задайте --dir infra/postgres|infra/ocr');
  process.exit(2);
}

try {
  console.log(computeInfraImageTag({ repoDir, treeish, dir }));
} catch (error) {
  console.error(`infra-image-tag: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
