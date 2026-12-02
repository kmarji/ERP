import { Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Logger, NotFoundException, Param, Post, Query, RawBodyRequest, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { RequestUser } from '../../common/tenancy/tenant-context';
import { CurrentUser, Public, Roles } from '../auth/auth.decorators';
import { ChatChannel, InboundMessage, RawRequest } from './channels/chat-channel';
import { WhatsAppChannel } from './channels/whatsapp.channel';
import { ChatAgentService } from './chat-agent.service';
import { ChatLinkService } from './chat-link.service';

export const CHAT_CHANNELS = 'CHAT_CHANNELS';
export type ChannelMap = Map<string, ChatChannel>;

const nonEmpty = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;
const wellFormed = (m: InboundMessage) => nonEmpty(m.senderId, 200) && nonEmpty(m.messageId, 300) && nonEmpty(m.text, 10_000);

@ApiTags('chat')
@Controller('chat')
export class ChatAgentController {
  private readonly log = new Logger(ChatAgentController.name);

  constructor(
    @Inject(CHAT_CHANNELS) private readonly channels: ChannelMap,
    private readonly links: ChatLinkService,
    private readonly agent: ChatAgentService,
    private readonly config: ConfigService,
  ) {}

  // Owner API. Static routes are declared before ':channel' so they win the match.
  @ApiBearerAuth() @Roles('OWNER') @Post('link-code') linkCode(@CurrentUser() user: RequestUser) {
    return this.links.createCode(user.id);
  }

  @ApiBearerAuth() @Roles('OWNER') @Get('links') list() {
    return this.links.list();
  }

  @ApiBearerAuth() @Roles('OWNER') @Delete('links/:id') async revoke(@Param('id') id: string) {
    await this.links.revoke(id);
    return {};
  }

  @ApiBearerAuth() @Roles('OWNER') @Get('channels') enabled() {
    return { channels: [...this.channels.keys()], contact: { whatsapp: this.config.get<string>('WHATSAPP_DISPLAY_NUMBER') } };
  }

  // Public webhooks: authenticated by the channel's signature check, never by a login.
  @Public() @SkipThrottle() @Get(':channel') handshake(@Param('channel') name: string, @Query() query: Record<string, string | undefined>, @Res() res: Response) {
    const channel = this.channels.get(name);
    if (!(channel instanceof WhatsAppChannel)) throw new NotFoundException();
    const challenge = channel.handshake(query);
    if (typeof challenge !== 'string') throw new ForbiddenException();
    res.type('text/plain').send(challenge);
  }

  @Public() @SkipThrottle() @HttpCode(200) @Post(':channel') async webhook(@Param('channel') name: string, @Req() req: RawBodyRequest<Request>) {
    const channel = this.channels.get(name);
    if (!channel) throw new NotFoundException();
    const raw: RawRequest = { headers: req.headers as RawRequest['headers'], rawBody: req.rawBody ?? Buffer.alloc(0), query: req.query as RawRequest['query'], body: req.body };
    if (!channel.verify(raw)) throw new UnauthorizedException();
    for (const msg of channel.parse(raw).filter(wellFormed)) {
      if (!(await this.agent.claim(msg))) continue;
      // Answer after the 200: an LLM turn can take over a minute and providers retry slow webhooks. Tests run inline.
      const job = this.agent.handle(msg, channel, req.ip ?? '').catch((e) => this.log.error(`chat message failed: ${(e as Error).message}`));
      if (process.env.CHAT_INLINE === '1') await job;
    }
    return {};
  }
}
