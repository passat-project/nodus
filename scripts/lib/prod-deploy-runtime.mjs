import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeFileAtomically } from './fs-lock.mjs';
import { computeInfraImageTag } from './infra-image-tag.mjs';
import { mergeDigestMap, replaceEnvValue, verifyDigestMap } from './prod-deploy.mjs';
import { imageLabel, repoDigests, resolveTagCommit } from './prod-deploy-io.mjs';

// I/O-часть выкатки (#1324), вынесенная из scripts/prod-deploy.mjs (I5):
// content-hash теги инфраструктуры, проверка labels образов, запись `.env`,
// digest-пины kit. Чистые функции — в prod-deploy.mjs.

export function resolveInfraTags({ repoDir, tag, images, env, current = false }) {
  const out = {};
  for (const image of images) {
    const tagVar = `NODUS_${image.toUpperCase()}_TAG`;
    let computed;
    try {
      computed = computeInfraImageTag({
        repoDir,
        treeish: tag,
        dir: `infra/${image}`,
      });
    } catch (error) {
      throw new Error(
        `не удалось вычислить content-hash тег инфраструктурного образа ${image} из ${tag}: ${error.message}`,
        { cause: error },
      );
    }
    // В обычной выкатке `.env` — «что было», его перезаписываем из тега.
    // В `--current` сверяем: якорь — git-tree, а не значение из `.env`;
    // пустое значение = тег ещё не записан (первый запуск на сервере).
    if (current) {
      const envValue = String(env[tagVar] ?? '').trim();
      if (envValue !== '' && envValue !== computed) {
        throw new Error(
          `в .env ${tagVar} «${envValue}» расходится с content-hash тега ${tag} «${computed}» — выкатка остановлена`,
        );
      }
    }
    out[image] = computed;
  }
  return out;
}

/** Проверяет метки образов выкатки (`contentHash` для infra, `revision` для портала). */
export function verifyImages({ tag, commit, services, infraTags, readLabel = imageLabel }) {
  for (const service of services) {
    const { image } = service;
    const ref = service.ref;
    if (!ref) throw new Error(`внутренняя ошибка: у образа ${image} нет ref выкатки`);
    if (service.tagVar) {
      const expected = infraTags[image];
      let actual;
      try {
        actual = readLabel(ref, 'org.nodus.infra.contentHash');
      } catch (error) {
        throw new Error(`не удалось прочитать образ ${ref}: ${error.message}`, { cause: error });
      }
      if (actual !== expected) {
        throw new Error(
          `образ ${ref} собран из «${actual || '—'}», а content-hash каталога infra/${image} — «${expected}»: образ и kit разошлись, выкатка остановлена`,
        );
      }
      continue;
    }
    let revision;
    try {
      revision = readLabel(ref, 'org.opencontainers.image.revision');
    } catch (error) {
      throw new Error(`не удалось прочитать образ ${ref}: ${error.message}`, { cause: error });
    }
    if (revision !== commit) {
      throw new Error(
        `образ ${ref} собран из «${revision || '—'}», а тег ${tag} указывает на ${commit}: образы и kit разошлись, выкатка остановлена`,
      );
    }
  }
}

export function writeDeployEnv(envPath, envText, values) {
  let next = envText;
  for (const [key, value] of Object.entries(values)) next = replaceEnvValue(next, key, value);
  writeEnvAtomically(envPath, next);
}

export function restoreEnv(envPath, envText) {
  writeEnvAtomically(envPath, envText);
  console.warn('prod-deploy: .env возвращён к исходному состоянию (выкатка не дошла до up)');
}

function writeEnvAtomically(envPath, text) {
  // Атомарная запись через случайный `.tmp-<rand>` с `O_EXCL | O_NOFOLLOW` и правами 0600 (W17-23).
  writeFileAtomically(envPath, text, 0o600);
}

export function verifyPinnedDigests({ kitDir, registry, target, services }) {
  const pinned = readPinnedDigests(kitDir);
  if (!pinned) return;
  verifyDigestMap({ pinned, actual: repoDigests(registry, target, services), services, target });
}

export function pinDigests(kitDir, registry, target, services) {
  const existing = readPinnedDigests(kitDir);
  const merged = mergeDigestMap({
    existing,
    actual: repoDigests(registry, target, services),
    services,
  });
  if (!merged.changed) return;
  // Атомарная запись digests.json (W17-23): обрыв не оставляет усечённый JSON.
  writeFileAtomically(
    join(kitDir, 'digests.json'),
    `${JSON.stringify(merged.next, null, 2)}\n`,
    0o644,
  );
}

function readPinnedDigests(kitDir) {
  const path = join(kitDir, 'digests.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`файл ${path} не разбирается — удалите его и выкатите версию заново`);
  }
}

/**
 * Извлекает kit-файлы (docker-compose.yml, compose.prod.yaml, prod-smoke.mjs) из git-тега
 * и атомарно собирает каталог `kit/<tag>` через `.tmp-<tag>-<rand>` + `renameSync` (W17-23).
 */
export function ensureKit({ repoDir, prod, tag, offline }) {
  const kitDir = join(prod, 'kit', tag);
  const files = ['docker-compose.yml', 'compose.prod.yaml'];
  const commit = resolveTagCommit(repoDir, tag, { offline });
  const sources = new Map();
  for (const file of files) {
    const content = showOptional(repoDir, tag, file);
    if (!content) {
      throw new Error(
        `в теге ${tag} нет ${file} — версия выпущена до перехода на готовые образы, выкатывайте по старому runbook`,
      );
    }
    sources.set(file, content);
  }
  const smoke = showOptional(repoDir, tag, 'scripts/prod-smoke.mjs');
  if (!smoke) throw new Error('в теге нет scripts/prod-smoke.mjs — смок нечем проверить выкатку');
  if (existsSync(kitDir)) {
    for (const file of files) {
      const targetPath = join(kitDir, file);
      if (!existsSync(targetPath) || !readFileSync(targetPath).equals(sources.get(file))) {
        throw new Error(
          `kit ${kitDir} расходится с тегом ${tag} (${file}) — каталог kit не редактируется вручную`,
        );
      }
    }
    return { kitDir, commit, smokePath: materializeSmoke(kitDir, smoke) };
  }
  const kitParent = join(prod, 'kit');
  mkdirSync(kitParent, { recursive: true });
  const tmpKitDir = join(kitParent, `.tmp-${tag}-${randomBytes(6).toString('hex')}`);
  let moved = false;
  try {
    mkdirSync(tmpKitDir, { recursive: true });
    for (const file of files) writeFileSync(join(tmpKitDir, file), sources.get(file));
    writeFileSync(join(tmpKitDir, 'prod-smoke.mjs'), smoke);
    renameSync(tmpKitDir, kitDir);
    moved = true;
  } finally {
    if (!moved) {
      try {
        rmSync(tmpKitDir, { recursive: true, force: true });
      } catch {
        // Не маскируем исходную ошибку сборки kit.
      }
    }
  }
  return { kitDir, commit, smokePath: join(kitDir, 'prod-smoke.mjs') };
}

/** Читает бинарное содержимое файла из git-тега (null при отсутствии). */
function showOptional(repoDir, tag, file) {
  try {
    return execFileSync('git', ['-C', repoDir, 'show', `${tag}:${file}`], {
      encoding: 'buffer',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/** Гарантирует совпадение `prod-smoke.mjs` внутри `kit/<tag>` с тегом. */
function materializeSmoke(kitDir, smoke) {
  if (!smoke) throw new Error('в теге нет scripts/prod-smoke.mjs — смок нечем проверить выкатку');
  const path = join(kitDir, 'prod-smoke.mjs');
  if (existsSync(path) && !readFileSync(path).equals(smoke)) {
    throw new Error(
      `kit ${kitDir} расходится с тегом (prod-smoke.mjs) — каталог kit не редактируется вручную`,
    );
  }
  if (!existsSync(path)) writeFileSync(path, smoke);
  return path;
}
