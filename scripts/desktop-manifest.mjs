#!/usr/bin/env node
// Генератор манифеста раздачи оболочки (#263): latest.json для
// tauri-plugin-updater (notes = список изменений новой версии — человекочита-
// емый, попадает в попап кнопки «Скачать приложение» из аннотации тега).
// Вызывается после `tauri build` (локально и в CI — .github/workflows/
// desktop-release.yml).
//
//   node scripts/desktop-manifest.mjs [--bundle-dir <dir>] [--out <file>]
//        [--notes <text>] [--url-prefix </desktop/releases/<v>/>] [--optional]
//
// latest.json: подписи — СОДЕРЖИМОЕ .sig-файлов; URL — относительные и по
// умолчанию плоские (/desktop/<имя>). Выпуск через CI кладёт файлы в
// версионный каталог и передаёт --url-prefix /desktop/releases/<v>/ — старые
// версии не перезаписываются, а манифест остаётся единственной подвижной
// точкой (#562). nginx web-контейнера абсолютизирует URL на раздаче
// (sub_filter, infra/nginx/web.conf), поэтому один манифест работает на любом
// домене коробки. Target-ключи: windows-x86_64-nsis / -msi — апдейтер ищет
// ключ по типу ТЕКУЩЕЙ установки, каналы обновления не пересекаются.
// `--optional`: без .sig (сборка без ключа подписи) — предупредить и выйти (0).

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as nodeParseArgs } from 'node:util';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseCliArgs(process.argv.slice(2));
  writeManifest(args);
}

/** Строгий разбор CLI-аргументов через `node:util` (W15-20): строковые значения,
 *  начинающиеся с `-`/`--` (при передаче через `=`), не превращаются в boolean и не ломают `latest.json`. */
export function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = nodeParseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        'bundle-dir': { type: 'string' },
        out: { type: 'string' },
        notes: { type: 'string' },
        'url-prefix': { type: 'string' },
        optional: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  return {
    bundleDir: parsed.values['bundle-dir'],
    out: parsed.values.out,
    notes: parsed.values.notes,
    urlPrefix: parsed.values['url-prefix'],
    optional: parsed.values.optional,
  };
}

function fail(message) {
  console.error(`desktop-manifest: ${message}`);
  process.exit(1);
}

function writeManifest({ bundleDir, out, notes, urlPrefix, optional }) {
  const bundle = resolve(repoRoot, bundleDir ?? 'apps/desktop/src-tauri/target/release/bundle');
  const tauriConf = JSON.parse(
    readFileSync(resolve(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
  );
  const version = tauriConf.version;

  // Файлы именно СВОЕЙ версии: в bundle-каталоге остаются артефакты
  // прошлых сборок — паттерн без версии взял бы устаревший установщик.
  const nsisExe = pickFile(
    resolve(bundle, 'nsis'),
    new RegExp(`^Nodus_${escapeRe(version)}_x64-setup\\.exe$`),
  );
  const msi = pickFile(
    resolve(bundle, 'msi'),
    new RegExp(`^Nodus_${escapeRe(version)}_x64.*\\.msi$`),
  );
  const missing = [nsisExe, msi].filter((f) => !f);
  if (missing.length > 0) fail(`в ${bundle} нет установщиков (nsis/msi) — сборка не выполнялась?`);
  if (!existsSync(`${nsisExe}.sig`)) {
    if (optional) {
      console.warn(
        `desktop-manifest: нет ${nsisExe}.sig — сборка без ключа подписи, latest.json не пишется`,
      );
      return;
    }
    fail(`нет ${nsisExe}.sig — собирайте с TAURI_SIGNING_PRIVATE_KEY (createUpdaterArtifacts)`);
  }

  const prefix = resolveUrlPrefix(urlPrefix);
  const platforms = {
    'windows-x86_64-nsis': platformEntry(prefix, nsisExe),
    // MSI-канал только если подпись есть (GPO-раскатка); fallback-ключ = NSIS
    ...(existsSync(`${msi}.sig`) ? { 'windows-x86_64-msi': platformEntry(prefix, msi) } : {}),
    'windows-x86_64': platformEntry(prefix, nsisExe),
  };
  if (notes !== undefined && typeof notes !== 'string') {
    fail('--notes должен быть строкой');
  }
  const manifest = {
    version,
    notes: notes ?? `Nodus ${version}`,
    pub_date: new Date().toISOString(),
    platforms,
  };
  // Явный --out — путь от корня репо (CI: dist/latest.json); дефолт — рядом
  // с установщиками в bundle-каталоге.
  const target = out ? resolve(repoRoot, out) : resolve(bundle, 'latest.json');
  mkdirSync(dirname(target), { recursive: true });
  // Минифицированно: nginx sub_filter матчит '"url":"/desktop/' как есть
  writeFileSync(target, `${JSON.stringify(manifest)}\n`);
  console.log(`desktop-manifest: ${target} (версия ${version}, url ${prefix})`);
}

function resolveUrlPrefix(value) {
  const prefix = value === undefined || value === true ? '/desktop/' : String(value);
  if (!/^\/desktop\/(.*\/)?$/.test(prefix)) {
    fail(`--url-prefix «${prefix}» должен начинаться с /desktop/ и кончаться /`);
  }
  return prefix;
}

function platformEntry(prefix, installerPath) {
  const base = installerPath.split(/[\\/]/).pop();
  return {
    signature: readFileSync(`${installerPath}.sig`, 'utf8').trim(),
    url: `${prefix}${base}`,
  };
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pickFile(dir, pattern) {
  if (!existsSync(dir)) return null;
  const match = readdirSync(dir).find((name) => pattern.test(name));
  return match ? resolve(dir, match) : null;
}
