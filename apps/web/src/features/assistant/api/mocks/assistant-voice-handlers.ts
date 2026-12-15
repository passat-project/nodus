import { HttpResponse, http } from 'msw';

import { canUse, forbidden } from './assistant-mock-http.js';

/**
 * Демо-распознавание голосового запроса ассистента (#1300): в мок-сборке
 * микрофон должен работать до живого `ai-stt`, иначе кнопка всегда даёт тост.
 */
export const assistantVoiceHandlers = [
  http.post('/api/v1/assistant/transcribe', () => {
    if (!canUse()) return forbidden();
    return HttpResponse.json({ text: 'Поставь задачу на завтра' });
  }),
];
