import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { computeInfraImageTag } from './infra-image-tag.mjs';
import { mergeDigestMap, replaceEnvValue, verifyDigestMap } from './prod-deploy.mjs';
import { imageLabel, repoDigests } from './prod-deploy-io.mjs';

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
  const tmp = `${envPath}.tmp`;
  // mode при создании: на Linux tmp не должен быть доступен шире владельца.
  // Windows ACL наследуется от каталога прод-данных — D:\NodusProd держим
  // доступным только администратору (runbook prod-update.md).
  writeFileSync(tmp, text, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows: chmod не задаёт ACL.
  }
  renameSync(tmp, envPath);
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
  writeFileSync(join(kitDir, 'digests.json'), `${JSON.stringify(merged.next, null, 2)}\n`);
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
