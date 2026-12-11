import { ErrorCode, mentionSuggestionsQuerySchema, searchRequestSchema } from '@nodus/contracts';
import { http, HttpResponse } from 'msw';

import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { runMockMentionSuggestions, runMockSearch } from './search-mock.js';

/** `GET /api/v1/search` и `/search/mention-suggestions` на моках (#952, #1395). */
export const searchHandlers = [
  http.get('/api/v1/search/mention-suggestions', ({ request }) => {
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    const projectId = url.searchParams.get('projectId');
    if (projectId !== null) raw.projectId = projectId;
    const onlyProject = url.searchParams.get('onlyProject');
    if (onlyProject !== null) raw.onlyProject = onlyProject;
    const parsed = mentionSuggestionsQuerySchema.safeParse(raw);
    if (!parsed.success) {
      return HttpResponse.json(
        { code: ErrorCode.VALIDATION_FAILED, message: 'Validation failed' },
        { status: 400 },
      );
    }
    return HttpResponse.json(
      runMockMentionSuggestions(parsed.data.projectId, getMockActor(), parsed.data.onlyProject),
    );
  }),

  http.get('/api/v1/search', ({ request }) => {
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of [
      'q',
      'types',
      'spaceIds',
      'projectId',
      'boostProjectId',
      'conversationId',
      'from',
      'to',
      'mode',
      'sort',
      'cursor',
      'limit',
    ]) {
      const value = url.searchParams.get(key);
      if (value !== null) raw[key] = value;
    }
    const parsed = searchRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return HttpResponse.json(
        {
          code: ErrorCode.VALIDATION_FAILED,
          message: 'Validation failed',
          details: {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
        },
        { status: 400 },
      );
    }
    return HttpResponse.json(runMockSearch(parsed.data, getMockActor()));
  }),
];
