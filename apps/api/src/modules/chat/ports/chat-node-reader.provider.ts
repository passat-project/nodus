import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import type { ChatNodeReader } from './chat-node-reader.port.js';

/**
 * Реализация read-порта `CHAT_NODE_READER` (#456): проверяет наличие живых
 * сообщений в беседе папки `project_node` в той же транзакции `tx`, под
 * advisory-локом структуры проекта.
 */
@Injectable()
export class ChatNodeReaderProvider implements ChatNodeReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly flags: FeatureFlagService,
  ) {}

  async hasLiveMessages(nodeId: string, tx?: TransactionClient): Promise<boolean> {
    if (!(await this.flags.isEnabled('chat'))) return false;
    const client = tx ?? this.prisma;
    const rows = await client.$queryRaw<Array<{ hit: boolean }>>(Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM conversations c
        JOIN messages m ON m.conversation_id = c.id
        WHERE c.type = 'project_node'
          AND c.node_id = ${nodeId}::uuid
          AND m.deleted_at IS NULL
          AND NOT m.obliterated
      ) AS hit
    `);
    return rows[0]?.hit === true;
  }
}
