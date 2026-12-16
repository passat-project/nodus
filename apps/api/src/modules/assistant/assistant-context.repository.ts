import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../core/database/prisma.service.js';
import type { ContextCheckpointRow } from './assistant.repository.types.js';

/**
 * Чекпоинты сжатия контекста ассистента (#1489). Отдельная таблица модуля —
 * вынесена из `AssistantRepository`, чтобы файл доступа к таблицам не рос
 * за 500 строк (I5).
 */
@Injectable()
export class AssistantContextRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listContextCheckpoints(sessionId: string): Promise<ContextCheckpointRow[]> {
    const rows = await this.prisma.assistantContextCheckpoint.findMany({
      where: { sessionId },
      orderBy: { seq: 'asc' },
    });
    return rows.map(mapContextCheckpoint);
  }

  async latestContextCheckpoint(sessionId: string): Promise<ContextCheckpointRow | null> {
    const row = await this.prisma.assistantContextCheckpoint.findFirst({
      where: { sessionId },
      orderBy: { seq: 'desc' },
    });
    return row ? mapContextCheckpoint(row) : null;
  }

  async createContextCheckpoint(input: {
    sessionId: string;
    seq: number;
    afterMessageId: string;
    tailFromMessageId: string | null;
    digest: string;
    tokensBefore: number;
    tokensAfter: number;
    modelId: string | null;
  }): Promise<ContextCheckpointRow> {
    const row = await this.prisma.assistantContextCheckpoint.create({ data: input });
    return mapContextCheckpoint(row);
  }
}

function mapContextCheckpoint(row: {
  id: string;
  sessionId: string;
  seq: number;
  afterMessageId: string;
  tailFromMessageId: string | null;
  digest: string;
  tokensBefore: number;
  tokensAfter: number;
  modelId: string | null;
  createdAt: Date;
}): ContextCheckpointRow {
  return {
    id: row.id,
    sessionId: row.sessionId,
    seq: row.seq,
    afterMessageId: row.afterMessageId,
    tailFromMessageId: row.tailFromMessageId,
    digest: row.digest,
    tokensBefore: row.tokensBefore,
    tokensAfter: row.tokensAfter,
    modelId: row.modelId,
    createdAt: row.createdAt,
  };
}
