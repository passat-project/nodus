import { kbPagesHandlers } from './kb-pages-handlers.js';
import { kbSpacesHandlers } from './kb-spaces-handlers.js';

/**
 * Единая точка экспорта MSW-хендлеров модуля «База знаний» (#1208).
 * Разделены на хендлеры пространств/проектов и хендлеры страниц/версий по правилу I5.
 */
export const kbHandlers = [...kbSpacesHandlers, ...kbPagesHandlers];
