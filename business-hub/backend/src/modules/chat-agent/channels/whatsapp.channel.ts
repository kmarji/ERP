import { createHmac, timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { ChatChannel, InboundMessage, RawRequest } from './chat-channel';

export class WhatsAppChannel implements ChatChannel {
  readonly name = 'whatsapp';

  constructor(private readonly config: ConfigService) {}

  verify(req: RawRequest): boolean {
    const secret = this.config.get<string>('WHATSAPP_APP_SECRET');
    const header = req.headers['x-hub-signature-256'];
    if (!secret || !header) return false;
    const expected = Buffer.from('sha256=' + createHmac('sha256', secret).update(req.rawBody).digest('hex'));
    const got = Buffer.from(header);
    return got.length === expected.length && timingSafeEqual(got, expected);
  }

  parse(req: RawRequest): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (const entry of req.body?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        for (const m of change?.value?.messages ?? []) {
          if (m?.type === 'text' && m.text?.body != null) {
            out.push({ channel: this.name, senderId: m.from, messageId: m.id, text: m.text.body });
          }
        }
      }
    }
    return out;
  }

  /** GET webhook verification: returns the challenge to echo, or null. */
  handshake(query: Record<string, string | undefined>): string | null {
    const token = this.config.get<string>('WHATSAPP_VERIFY_TOKEN');
    return token && query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === token
      ? (query['hub.challenge'] ?? null)
      : null;
  }

  async send(senderId: string, text: string): Promise<void> {
    const id = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const res = await fetch(`https://graph.facebook.com/v21.0/${id}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.config.get<string>('WHATSAPP_ACCESS_TOKEN')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: senderId, type: 'text', text: { body: text } }),
    });
    if (!res.ok) throw new Error(`WhatsApp send failed: ${res.status}`);
  }
}
