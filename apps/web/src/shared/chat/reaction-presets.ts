/**
 * Пресеты эмодзи реакций (#124): быстрый ряд ховер-попапа и раскрываемая
 * сетка. Эмодзи-строка — идентификатор (хранится в БД/контракте); отрисовка —
 * АНИМИРОВАННЫМ WebP из набора Noto Animated Emoji by Google (CC BY 4.0;
 * Lottie-векторы отрендерены в 64px WebP/30fps, self-hosted /reactions/*,
 * браузеры играют нативно — без библиотек; атрибуция и лицензия —
 * public/reactions/LICENSE-NotoAnimatedEmoji.txt). Пресет собран из
 * анимированных в наборе глифов (не все Unicode покрыты — взяты
 * равнозначные замены). Эмодзи без ассета (чужая реакция
 * вне пресета) рендерится текстовым глифом браузера.
 */

/** Базовая реакция ховер-пилюли (#132): клик по пилюле ставит/снимает её
 *  сразу, без панели (модель Telegram/Битрикс24). Кастомизация дефолтной и
 *  списка быстрых — будущее «Настройки портала» (#133). */
export const REACTION_BASE = '👍' as const;

/** Быстрый ряд попапа (набор — реф Битрикс24). */
export const REACTION_QUICK = ['👍', '❤️', '😂', '🔥', '😄', '🎉'] as const;

/** Сетка за шевроном: ходовые деловые/эмоциональные + паритет с Bitrix24 (#1375). */
export const REACTION_MORE = [
  '👏',
  '🙏',
  '🤝',
  '👌',
  '✅',
  '⭐',
  '💯',
  '🚀',
  '🤔',
  '😮',
  '😉',
  '😎',
  '🥳',
  '🙌',
  '😊',
  '😅',
  '🙂',
  '😢',
  '😭',
  '😠',
  '🤯',
  '👀',
  '💗',
  '🫠',
  '🥲',
  '💡',
  '👎',
  '💩',
  '💣',
  '💪',
  '🥰',
  '🥺',
  '😈',
  '🤡',
  '😳',
  '😕',
  '😐',
  '❌',
  '❓',
  '❗',
  '🤟',
  '🤒',
  '😜',
  '🥀',
] as const;

/** Юникод → анимированный WebP (Google Noto Animated Emoji, CC BY 4.0). */
export const REACTION_ASSETS: Readonly<Record<string, string>> = {
  '👍': '/reactions/thumbs_up.webp',
  '❤️': '/reactions/red_heart.webp',
  '😂': '/reactions/face_with_tears_of_joy.webp',
  '🔥': '/reactions/fire.webp',
  '😄': '/reactions/grinning_face_with_big_eyes.webp',
  '🎉': '/reactions/party_popper.webp',
  '👏': '/reactions/clapping_hands.webp',
  '🙏': '/reactions/folded_hands.webp',
  '🤝': '/reactions/handshake.webp',
  '👌': '/reactions/ok_hand.webp',
  '⭐': '/reactions/star.webp',
  '💯': '/reactions/hundred_points.webp',
  '🚀': '/reactions/rocket.webp',
  '🤔': '/reactions/thinking_face.webp',
  '😮': '/reactions/face_with_open_mouth.webp',
  '😉': '/reactions/winking_face.webp',
  '😎': '/reactions/smiling_face_with_sunglasses.webp',
  '🙌': '/reactions/raising_hands.webp',
  '😊': '/reactions/smiling_face_with_smiling_eyes.webp',
  '😅': '/reactions/grinning_face_with_sweat.webp',
  '🙂': '/reactions/slightly_smiling_face.webp',
  '😢': '/reactions/crying_face.webp',
  '😭': '/reactions/loudly_crying_face.webp',
  '😠': '/reactions/angry_face.webp',
  '🤯': '/reactions/exploding_head.webp',
  '👀': '/reactions/eyes.webp',
  '💗': '/reactions/sparkling_heart.webp',
  '😘': '/reactions/face_blowing_a_kiss.webp',
  '🫠': '/reactions/melting_face.webp',
  '🥲': '/reactions/smiling_face_with_tear.webp',
  '✅': '/reactions/check_mark_button.webp',
  '🥳': '/reactions/party_face.webp',
  '💡': '/reactions/light_bulb.webp',
  '👎': '/reactions/thumbs_down.webp',
  '💩': '/reactions/pile_of_poo.webp',
  '💣': '/reactions/bomb.webp',
  '💪': '/reactions/flexed_biceps.webp',
  '🥰': '/reactions/smiling_face_with_hearts.webp',
  '🥺': '/reactions/pleading_face.webp',
  '😈': '/reactions/smiling_face_with_horns.webp',
  '🤡': '/reactions/clown_face.webp',
  '😳': '/reactions/flushed_face.webp',
  '😕': '/reactions/confused_face.webp',
  '😐': '/reactions/neutral_face.webp',
  '❌': '/reactions/cross_mark.webp',
  '❓': '/reactions/question_mark.webp',
  '❗': '/reactions/exclamation_mark.webp',
  '🤟': '/reactions/love_you_gesture.webp',
  '🤒': '/reactions/face_with_thermometer.webp',
  '😜': '/reactions/winking_face_with_tongue.webp',
  '🥀': '/reactions/wilted_flower.webp',
};

/** Путь анимированного ассета реакции (null — рендерить текстовый глиф). */
export function reactionAsset(emoji: string): string | null {
  return REACTION_ASSETS[emoji] ?? null;
}
