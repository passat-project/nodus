import { Controller, Header, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import {
  assistantTranscriptionResponseSchema,
  ErrorCode,
  Permission,
  type AssistantTranscriptionResponse,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { readVoiceFile, readVoiceMultipart, voiceFileName } from './assistant-voice.multipart.js';
import { AssistantVoiceService } from './assistant-voice.service.js';

/**
 * Голосовой ввод ассистента (#1300): multipart-аудио → self-hosted STT →
 * текст для поля запроса. Флаг `assistant` (I10) + право `assistant.use`
 * (I8) — как у остальных маршрутов диалога.
 */
@ApiTags('assistant')
@ApiBearerAuth()
@RequireFeature('assistant')
@RequirePermissions(Permission.ASSISTANT_USE)
@Controller('assistant')
export class AssistantVoiceController {
  constructor(private readonly voice: AssistantVoiceService) {}

  @Post('transcribe')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Audit({ action: 'assistant.voice_transcribe' })
  @ApiOperation({
    summary: 'Распознать голосовой запрос ассистента (multipart: durationMs + file)',
  })
  @ApiOkResponse({ standardSchema: assistantTranscriptionResponseSchema })
  @ApiErrors(400, 401, 403, 413, 415, 422, 429, 502, 503)
  async transcribe(@Req() request: FastifyRequest): Promise<AssistantTranscriptionResponse> {
    const { file, durationMs, mime } = await readVoiceMultipart(request);
    // STT выключен профилем `ai-stt`: не буферизуем аудио и не держим GPU-очередь.
    if (!this.voice.isAvailable()) {
      file.file.resume();
      throw new DomainException(
        ErrorCode.ASSISTANT_STT_UNAVAILABLE,
        'Speech recognition is disabled',
        undefined,
        503,
      );
    }
    // Приём аудио ограничен 2 слотами: медленная загрузка не держит GPU-слот,
    // а конкурирующие загрузки не плодят буферы 12 МБ без предела.
    if (!this.voice.tryAcquireUpload()) {
      file.file.resume();
      throw new DomainException(ErrorCode.RATE_LIMITED, 'Audio upload is busy', undefined, 429);
    }
    try {
      const audio = await readVoiceFile(file);
      return await this.voice.transcribe({
        audio,
        mime,
        filename: voiceFileName(mime),
        durationMs,
      });
    } finally {
      this.voice.releaseUpload();
    }
  }
}
