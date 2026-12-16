import { ui, type CompanySystemChatKey, type ConversationPermissions } from '@nodus/contracts';

/** Запись системного корпоративного чата, найденная или созданная в транзакции. */
export interface CompanySystemConversation {
  id: string;
  systemKey: CompanySystemChatKey;
  type: 'group' | 'project_channel';
  title: string;
  createdBy: string;
  created: boolean;
}

/** Конфигурация системного корпоративного чата при создании и подхвате на проде. */
export interface CompanyChatSpec {
  systemKey: CompanySystemChatKey;
  type: 'group' | 'project_channel';
  title: string;
  description: string;
  permissions: ConversationPermissions;
}

/** Описание обоих системных корпоративных чатов (#1590): «Общий чат» и «Новости компании». */
export const COMPANY_CHAT_SPECS: readonly CompanyChatSpec[] = [
  {
    systemKey: 'company_news',
    type: 'project_channel',
    title: ui.chat.companyNewsTitle,
    description: 'Официальные новости и объявления; обсуждение — в тредах постов.',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'admin',
      removeMembers: 'admin',
      post: 'admin',
      manageSettings: 'owner',
    },
  },
  {
    systemKey: 'company_general',
    type: 'group',
    title: ui.chat.companyGeneralTitle,
    description: 'Общий рабочий чат сотрудников компании.',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'admin',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
  },
];
