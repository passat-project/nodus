import type {
  FormDecor,
  FormDecorKind,
  FormHeight,
  FormLock,
  FormWidth,
  LockEditors,
} from '@nodus/contracts';
import { isFormDecor } from '@nodus/contracts';

/**
 * Модель редактора окна (#496, Р1/Р2): один упорядоченный список элементов —
 * поля хоста и оформление — плюс замки окна. Хост (окно создания, окно
 * кнопки, папка, проект, строка реестра) переводит свою форму в список и
 * обратно; своё (обязательность, скрытое значение, формула, состояние слота)
 * хост держит в `extra` поля — редактор его не читает, только передаёт.
 * Чистые функции: черновик живёт в редакторе до «Готово» одним шагом.
 */

export interface BuilderField<X = unknown> {
  kind: 'field';
  key: string;
  /** Своя подпись в этом окне; null — стандартная. */
  label: string | null;
  hint: string | null;
  width: FormWidth;
  height?: FormHeight;
  /** Неподвижная строка окна (название создания): не двигается и не убирается. */
  fixed?: boolean;
  extra: X;
}

/** Блок окна — раздел, который рисует не поле, а своя форма (трудозатраты,
 *  итог, файлы, причина, чек-лист). Тот же элемент списка, что поле: своя
 *  подпись, подсказка, настройки и место; отличие — содержимое и параметры
 *  (`extra`). `block` — вид блока у хоста (`time`, `result`, `chip:...`). */
export interface BuilderBlock<X = unknown> {
  kind: 'block';
  block: string;
  /** Уникальный id для повторяемых блоков (например, `page_break`). */
  id?: string;
  label: string | null;
  hint: string | null;
  extra: X;
}

export type BuilderItem<X = unknown> = BuilderField<X> | BuilderBlock<X> | FormDecor;

export interface BuilderValue<X = unknown> {
  items: BuilderItem<X>[];
  locks: FormLock[];
}

export function isBuilderField<X>(item: BuilderItem<X>): item is BuilderField<X> {
  return item.kind === 'field';
}

export function isBuilderBlock<X>(item: BuilderItem<X>): item is BuilderBlock<X> {
  return item.kind === 'block';
}

/** Устойчивый id элемента: ключ поля, вид блока (с id для повторяемых) или id оформления. */
export function itemId(item: BuilderItem<unknown>): string {
  if (isFormDecor(item)) return item.id;
  if (isBuilderBlock(item)) return item.id ? `b:${item.block}:${item.id}` : `b:${item.block}`;
  return `f:${item.key}`;
}

export function fieldCount(
  items: readonly BuilderItem<unknown>[],
  predicate?: (key: string) => boolean,
): number {
  return items.filter((item) => isBuilderField(item) && (predicate ? predicate(item.key) : true))
    .length;
}

export function blockCount(items: readonly BuilderItem<unknown>[]): number {
  return items.filter(isBuilderBlock).length;
}

/** Индекс первого блока: до него — поля и оформление, после — только блоки.
 *  Блоки нельзя ставить между полями: сотрудник видит поля одним списком,
 *  а блоки — своим порядком (порядок блоков редактор соблюдает). */
export function blocksStart(items: readonly BuilderItem<unknown>[]): number {
  const index = items.findIndex(isBuilderBlock);
  return index < 0 ? items.length : index;
}

/** Число ведущих неподвижных (`fixed`) строк в начале формы (W16-21): перед ними вставлять нельзя. */
export function leadingFixedCount(items: readonly BuilderItem<unknown>[]): number {
  let count = 0;
  while (count < items.length) {
    const item = items[count]!;
    if (!isBuilderField(item) || !item.fixed) break;
    count += 1;
  }
  return count;
}

/** Куда встанет элемент при перетаскивании или клавиатурном сдвиге: поля — до блоков,
 *  блоки — после полей (если хост не разрешил свободное перемешивание `allowInterleavedBlocks`),
 *  ведущие `fixed`-строки не смещаются (W16-21). Возвращает допустимый индекс вставки (0..n). */
export function clampInsert<X>(
  items: readonly BuilderItem<X>[],
  from: number,
  before: number,
  allowInterleavedBlocks = false,
): number {
  const item = items[from];
  if (!item) return before;
  if (isBuilderField(item) && item.fixed) return from;
  const minIndex = leadingFixedCount(items);
  if (allowInterleavedBlocks) return Math.max(minIndex, Math.min(before, items.length));
  const boundary = blocksStart(items);
  if (isBuilderBlock(item))
    return Math.max(Math.max(minIndex, boundary), Math.min(before, items.length));
  return Math.max(minIndex, Math.min(before, boundary));
}

/** Добавляет элементы из палитры в допустимую зону формы (поля/декор — до блоков, W16-21). */
export function appendItemsToRegion<X>(
  items: readonly BuilderItem<X>[],
  added: readonly BuilderItem<X>[],
  allowInterleavedBlocks = false,
): BuilderItem<X>[] {
  if (added.length === 0) return [...items];
  const first = added[0]!;
  if (allowInterleavedBlocks || isBuilderBlock(first)) {
    return [...items, ...added];
  }
  const at = Math.max(leadingFixedCount(items), blocksStart(items));
  return [...items.slice(0, at), ...added, ...items.slice(at)];
}

export function decorCount(items: readonly BuilderItem<unknown>[]): number {
  return items.filter(isFormDecor).length;
}

/** Перестановка: `before` — индекс, ПЕРЕД которым встаёт элемент (0..n). */
export function moveItem<X>(
  items: readonly BuilderItem<X>[],
  from: number,
  before: number,
): BuilderItem<X>[] {
  if (from < 0 || from >= items.length || before < 0 || before > items.length) return [...items];
  const to = before > from ? before - 1 : before;
  if (to === from) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

export function insertItem<X>(
  items: readonly BuilderItem<X>[],
  index: number,
  item: BuilderItem<X>,
): BuilderItem<X>[] {
  const next = [...items];
  next.splice(Math.max(0, Math.min(index, items.length)), 0, item);
  return next;
}

export function removeItem<X>(items: readonly BuilderItem<X>[], id: string): BuilderItem<X>[] {
  return items.filter((item) => itemId(item) !== id || (isBuilderField(item) && item.fixed));
}

/** Черновик текста: пустой/пробельный → null (стандартная подпись), иначе
 *  значение как набрано — хвостовой пробел не стирается во время ввода
 *  (#1379, #1544); финальный trim делает сериализатор формы. */
function draftText(value: string | null | undefined): string | null {
  if (value == null) return null;
  return value.trim().length > 0 ? value : null;
}

export type FieldPatch<X> = Partial<
  Pick<BuilderField<X>, 'label' | 'hint' | 'width' | 'height'>
> & {
  extra?: Partial<X>;
};

/** Правка поля: пустая подпись/подсказка → null (стандартная, без подсказки). */
export function patchField<X>(
  items: readonly BuilderItem<X>[],
  key: string,
  patch: FieldPatch<X>,
): BuilderItem<X>[] {
  return items.map((item) => {
    if (!isBuilderField(item) || item.key !== key) return item;
    const { extra, ...layout } = patch;
    const next: BuilderField<X> = { ...item, ...layout };
    if ('label' in patch) next.label = draftText(patch.label);
    if ('hint' in patch) next.hint = draftText(patch.hint);
    if (extra) next.extra = { ...item.extra, ...extra };
    return next;
  });
}

export type BlockPatch<X> = Partial<Pick<BuilderBlock<X>, 'label' | 'hint'>> & {
  extra?: Partial<X>;
};

/** Правка блока по его `itemId(block)` (или `block.block` для неповторяемых):
 *  пустая подпись/подсказка → null (стандартная, без подсказки). */
export function patchBlock<X>(
  items: readonly BuilderItem<X>[],
  blockOrId: string,
  patch: BlockPatch<X>,
): BuilderItem<X>[] {
  return items.map((item) => {
    if (!isBuilderBlock(item)) return item;
    if (itemId(item) !== blockOrId && item.block !== blockOrId) return item;
    const { extra, ...layout } = patch;
    const next: BuilderBlock<X> = { ...item, ...layout };
    if ('label' in patch) next.label = draftText(patch.label);
    if ('hint' in patch) next.hint = draftText(patch.hint);
    if (extra) next.extra = { ...item.extra, ...extra };
    return next;
  });
}

export function patchDecorText<X>(
  items: readonly BuilderItem<X>[],
  id: string,
  text: string,
): BuilderItem<X>[] {
  return items.map((item) =>
    isFormDecor(item) && item.id === id && item.kind !== 'gap' ? { ...item, text } : item,
  );
}

/** Генерирует валидный id элемента оформления по контракту `^d[a-z0-9]{6,20}$`. */
export function newDecorId(random: () => number = Math.random): string {
  let id = 'd';
  for (let i = 0; i < 10; i += 1) id += Math.floor(random() * 36).toString(36);
  return id;
}

/** Новый элемент оформления; id по контракту `^d[a-z0-9]{6,20}$`. */
export function newDecor(kind: FormDecorKind, random: () => number = Math.random): FormDecor {
  const id = newDecorId(random);
  return kind === 'gap' ? { kind, id } : { kind, id, text: '' };
}

export function lockOf(locks: readonly FormLock[], key: string): LockEditors | null {
  return locks.find((lock) => lock.key === key)?.editors ?? null;
}

/** Замок поля: null — снять; иначе поставить или сменить «кто правит». */
export function setLock(
  locks: readonly FormLock[],
  key: string,
  editors: LockEditors | null,
): FormLock[] {
  const rest = locks.filter((lock) => lock.key !== key);
  return editors === null ? rest : [...rest, { key, editors }];
}

/** Поля каталога, которых ещё нет в черновике окна. */
export function availableOf<O extends { key: string }>(
  catalog: readonly O[],
  items: readonly BuilderItem<unknown>[],
): O[] {
  const used = new Set(items.filter(isBuilderField).map((field) => field.key));
  return catalog.filter((option) => !used.has(option.key));
}
