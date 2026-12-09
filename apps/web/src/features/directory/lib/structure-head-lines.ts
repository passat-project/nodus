/**
 * Разбиение значения карточки структуры на две строки по словам (#1287).
 *
 * Владелец: если хотя бы одно ФИО (или должность) не влезает в строку, все
 * такие значения принудительно двухстрочные; первая строка начинается с
 * фамилии. Делим по словам на две максимально ровные по ширине части.
 * Точная ширина шрифта здесь не нужна: длины слов — устойчивый прокси,
 * достаточный для 2–6 слов в карточке 288 px; первая строка ФИО получает
 * запас под чип команды, который стоит сразу после неё.
 *
 * Одно слово — первая строка, вторая пустая (владелец: так и для ФИО, и для
 * должности). Пустая строка нужна, чтобы сохранить общий двухстрочный ритм.
 */
export interface TwoLineSplit {
  first: string;
  second: string;
}

export function splitBalancedTwoLines(
  value: string,
  options: { firstLineReserve?: number } = {},
): TwoLineSplit {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { first: '', second: '' };
  if (words.length === 1) return { first: words[0]!, second: '' };
  if (words.length === 2) return { first: words[0]!, second: words[1]! };

  const reserve = Math.max(0, options.firstLineReserve ?? 0);
  let bestIndex = 1;
  let bestMax = Number.POSITIVE_INFINITY;
  for (let index = 1; index < words.length; index += 1) {
    const first = words.slice(0, index);
    const second = words.slice(index);
    const firstWeight =
      first.reduce((sum, word) => sum + word.length, 0) + Math.max(0, first.length - 1) + reserve;
    const secondWeight =
      second.reduce((sum, word) => sum + word.length, 0) + Math.max(0, second.length - 1);
    const max = Math.max(firstWeight, secondWeight);
    if (max < bestMax) {
      bestMax = max;
      bestIndex = index;
    }
  }
  return {
    first: words.slice(0, bestIndex).join(' '),
    second: words.slice(bestIndex).join(' '),
  };
}
