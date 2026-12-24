import { Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Панель ЭМОДЗИ медиа-пикера композера (#130; вкладки — #143, оболочка в
 * media-picker.tsx): категории + поиск (EN имена + RU ключевые слова CLDR) +
 * «Недавние» (localStorage). Выбор — вставка юникода в позицию каретки
 * (вставку делает хост через onPick); панель НЕ закрывается — эмодзи ставят
 * серией (канон Telegram: пикер живёт, пока пользователь не уйдёт).
 *
 * Данные — 1906 эмодзи Unicode 16.0 (без тонов кожи) из
 * public/emoji/emoji-data.json (~60КБ gzip), грузятся fetch'ем при первом
 * открытии панели (бандл старта не платит); русские имена `t` (CLDR tts,
 * тултипы и поиск, #1831) дополняет scripts/emoji-tts.mjs (#165). Глифы —
 * шрифтом Noto Color Emoji (self-host, #130): единый «гугловский» вид на
 * любом устройстве.
 */

const RECENT_KEY = 'nodus-emoji-recent-v1';
const RECENT_MAX = 24;

export function recentEmojis(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function pushRecentEmoji(emoji: string): void {
  const next = [emoji, ...recentEmojis().filter((x) => x !== emoji)].slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

export interface EmojiEntry {
  /** Юникод-глиф (вставляется в текст как есть). */
  e: string;
  /** Английское имя (unicode) — поиск. */
  n: string;
  /** Русские ключевые слова (CLDR tts + default) — поиск. */
  s?: string;
  /** Русское имя (CLDR tts) — подпись/тултип (I15); дополняется
   *  scripts/emoji-tts.mjs (генератор — там же, пробел #130 закрыт #165). */
  t?: string;
}

/** Подпись глифа: русское имя с заглавной; без русской аннотации (флаг
 *  Сарка — единственный) — английское имя. Русские тултипы заодно гасят
 *  автоперевод страницы («Астронавт» из англ. title). */
function emojiTitle(entry: EmojiEntry): string {
  const label = entry.t ?? entry.n;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** Нормализация поискового текста эмодзи (#1831): регистр, ё→е, пунктуация
 *  (двоеточие в «флаг: Кирибати») → пробел, чтобы «флаг кирибати» и «кири»
 *  находили одну и ту же запись. */
function normalizeEmojiSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}+#-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Поисковый хеш: английское имя + русские теги s + русское имя t. */
function emojiSearchHaystack(entry: EmojiEntry): string {
  return normalizeEmojiSearchText([entry.n, entry.s, entry.t].filter(Boolean).join(' '));
}

interface EmojiGroupJson {
  id: string;
  emojis: EmojiEntry[];
}

interface EmojiData {
  EMOJI_GROUPS: EmojiGroupJson[];
}

type Section = { id: string; title: string; emojis: EmojiEntry[] };

/** Названия категорий — из i18n (I15), данные их не несут. */
const GROUP_TITLES: Record<string, string> = {
  smileys: ui.chat.emojiGroupSmileys,
  people: ui.chat.emojiGroupPeople,
  nature: ui.chat.emojiGroupNature,
  food: ui.chat.emojiGroupFood,
  activity: ui.chat.emojiGroupActivity,
  travel: ui.chat.emojiGroupTravel,
  objects: ui.chat.emojiGroupObjects,
  symbols: ui.chat.emojiGroupSymbols,
  flags: ui.chat.emojiGroupFlags,
};

/** Данные — public/emoji/emoji-data.json (Unicode 16.0 + CLDR ru; генерация,
 *  вне линтера I5): 204КБ, gzip ~60КБ, грузится ПРИ ОТКРЫТИИ панели один раз.
 *  Отвергнутый промис НЕ кэшируется (сброс dataCache в catch панели — иначе
 *  вечная «Загрузка…», урок #130). */
let dataCache: Promise<EmojiData> | null = null;
function loadEmojiData(): Promise<EmojiData> {
  dataCache ??= fetch('/emoji/emoji-data.json')
    .then((res) => {
      if (!res.ok) throw new Error('emoji data unavailable');
      return res.json() as Promise<{ groups: EmojiGroupJson[] }>;
    })
    .then((json) => ({ EMOJI_GROUPS: json.groups }));
  return dataCache;
}

/** Контент вкладки «Эмодзи» (оболочка/вкладки — media-picker.tsx):
 *  грузит данные при первом монтировании (панель открывается — вкладка
 *  живёт), далее только ре-рендеры секций. */
export function EmojiPanel({
  onPick,
  action,
}: {
  onPick: (emoji: string) => void;
  /** Слот справа от поиска (крестик закрытия инлайн-палитры в диалоге #143). */
  action?: React.ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [data, setData] = useState<EmojiData | null>(null);
  const [recent, setRecent] = useState<string[]>(() => recentEmojis());

  useEffect(() => {
    if (data) return;
    let live = true;
    void loadEmojiData()
      .then((loaded) => {
        if (live) setData(loaded);
      })
      .catch(() => {
        dataCache = null; // сброс: следующий ретрай снова фетчит
      });
    return () => {
      live = false;
    };
  }, [data]);

  /** Индекс поиска считается один раз после загрузки словаря эмодзи (#1831). */
  const indexedEmojis = useMemo(() => {
    if (!data) return [];
    return data.EMOJI_GROUPS.flatMap((group) =>
      group.emojis.map((entry) => ({ entry, haystack: emojiSearchHaystack(entry) })),
    );
  }, [data]);

  const sections = useMemo<Section[]>(() => {
    if (!data) return [];
    const trimmed = query.trim();
    if (trimmed.length > 0) {
      // Кэшируем нормализованный запрос и не считаем пустой результат нормализации
      // (например, ввод «:» или «...») совпадением со всеми эмодзи (#1831).
      let lastRaw = '';
      let lastNorm = '';
      const found = filterWithLayoutFallback(indexedEmojis, trimmed, (item, q) => {
        if (q !== lastRaw) {
          lastRaw = q;
          lastNorm = normalizeEmojiSearchText(q);
        }
        return lastNorm.length > 0 && item.haystack.includes(lastNorm);
      }).map((item) => item.entry);
      return [{ id: 'search', title: ui.chat.emojiSearchResults, emojis: found.slice(0, 120) }];
    }
    const sections = data.EMOJI_GROUPS.map((group) => ({
      id: group.id,
      title: GROUP_TITLES[group.id] ?? group.id,
      emojis: group.emojis,
    }));
    if (recent.length > 0) {
      const byEmoji = new Map(indexedEmojis.map(({ entry }) => [entry.e, entry]));
      const recentEntries = recent
        .map((e) => byEmoji.get(e))
        .filter((e): e is NonNullable<typeof e> => Boolean(e));
      if (recentEntries.length > 0) {
        sections.unshift({ id: 'recent', title: ui.chat.emojiRecent, emojis: recentEntries });
      }
    }
    return sections;
  }, [data, indexedEmojis, query, recent]);

  function pick(emoji: string) {
    pushRecentEmoji(emoji);
    setRecent(recentEmojis());
    onPick(emoji);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border p-2">
        <div className="flex items-center gap-1">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={ui.chat.emojiSearch}
            className="h-8 flex-1 text-sm"
            aria-label={ui.chat.emojiSearch}
          />
          {action}
        </div>
      </div>
      {/* overflow-x-hidden: сетка глифов никогда не скроллится горизонтально
          (субпиксельная пара px рождала гориз. скроллбар — ревизия 30.09). */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-2">
        {data === null ? (
          <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
            <Search className="mr-2 size-4 animate-pulse" strokeWidth={1.75} />
            {ui.chat.emojiLoading}
          </div>
        ) : sections.length === 0 || sections.every((section) => section.emojis.length === 0) ? (
          <div className="flex h-40 items-center justify-center text-sm text-muted-foreground">
            {ui.chat.emojiNothingFound}
          </div>
        ) : (
          sections.map((section) => (
            <section key={section.id} className="mb-1">
              <h3 className="px-1 pb-1 text-xs font-medium text-muted-foreground">
                {section.title}
              </h3>
              <div className="grid grid-cols-8 gap-0.5">
                {section.emojis.map((entry) => (
                  <button
                    key={entry.e}
                    type="button"
                    aria-label={emojiTitle(entry)}
                    title={emojiTitle(entry)}
                    onClick={() => pick(entry.e)}
                    className={cn(
                      'flex size-9 cursor-pointer items-center justify-center rounded-lg text-2xl transition-transform hover:scale-110 hover:bg-accent',
                    )}
                  >
                    {entry.e}
                  </button>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
