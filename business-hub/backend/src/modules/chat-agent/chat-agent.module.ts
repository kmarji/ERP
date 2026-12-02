import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { adapterMode } from '../integrations/adapter-mode';
import { InventoryModule } from '../inventory/inventory.module';
import { PosModule } from '../pos/pos.module';
import { WorkforceModule } from '../workforce/workforce.module';
import { ChatChannel } from './channels/chat-channel';
import { ConsoleChannel } from './channels/console.channel';
import { WhatsAppChannel } from './channels/whatsapp.channel';
import { CHAT_CHANNELS, ChatAgentController } from './chat-agent.controller';
import { ChatAgentService } from './chat-agent.service';
import { ChatLinkService } from './chat-link.service';
import { ClaudeChatAdapter, LlmChatAdapter, StubChatAdapter } from './llm-chat.adapter';
import { ReportTools } from './report-tools';

@Module({
  imports: [PosModule, InventoryModule, WorkforceModule],
  controllers: [ChatAgentController],
  providers: [
    ConsoleChannel,
    {
      provide: CHAT_CHANNELS,
      inject: [ConfigService, ConsoleChannel],
      useFactory: (c: ConfigService, console: ConsoleChannel) => {
        const names = (c.get<string>('CHAT_CHANNELS') ?? 'console').split(',').map((s) => s.trim()).filter(Boolean);
        const make = (n: string): ChatChannel => {
          if (n === 'console') return console;
          if (n === 'whatsapp') return new WhatsAppChannel(c);
          throw new Error(`Unknown chat channel '${n}' in CHAT_CHANNELS (use console, whatsapp)`);
        };
        return new Map(names.map((n) => [n, make(n)]));
      },
    },
    {
      provide: LlmChatAdapter,
      inject: [ConfigService],
      useFactory: (c: ConfigService) => {
        const mode = adapterMode(c, 'chat_llm');
        if (mode === 'stub') return new StubChatAdapter();
        if (mode !== 'claude') throw new Error(`Unknown CHAT_LLM_MODE '${mode}' (use 'stub' or 'claude')`);
        const key = c.get<string>('CHAT_LLM_API_KEY');
        if (!key) throw new Error('CHAT_LLM_MODE=claude needs CHAT_LLM_API_KEY');
        return new ClaudeChatAdapter(key, c.get<string>('CHAT_LLM_MODEL') || undefined);
      },
    },
    ReportTools,
    ChatLinkService,
    ChatAgentService,
  ],
})
export class ChatAgentModule {}
