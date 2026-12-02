import { createHmac, timingSafeEqual } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { ChatChannel, InboundMessage, RawRequest } from './chat-channel';

const arr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class WhatsAppChannel implements ChatChannel {
  readonly name = 'whatsapp';
  readonly signed = true;

  constructor(private readonly config: ConfigService) {}

  verify(req: RawRequest): boolean {
    const secret = this.config.get<string>('WHATSAPP_APP_SECRET');
    const header = req.headers['x-hub-signature-256'];
    if (!secret || !header) return false;
    return safeEqual(header, 'sha256=' + createHmac('sha256', secret).update(req.rawBody).digest('hex'));
  }

  parse(req: RawRequest): InboundMessage[] {
    const out: InboundMessage[] = [];
    for (const entry of arr(req.body?.entry)) {
      for (const change of arr(entry?.changes)) {
        for (const m of arr(change?.value?.messages)) {
          if (m?.type === 'text' && str(m.from) && str(m.id) && str(m.text?.body)) {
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
    const given = query['hub.verify_token'];
    return token && given && query['hub.mode'] === 'subscribe' && safeEqual(given, token)
      ? (query['hub.challenge'] ?? null)
      : null;
  }

  async send(senderId: string, text: string): Promise<void> {
    const id = this.config.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const res = await fetch(`https://graph.facebook.com/v21.0/${id}/messages`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000), // a hung Graph call must not stall the owner's serialized queue
      headers: {
        Authorization: `Bearer ${this.config.get<string>('WHATSAPP_ACCESS_TOKEN')}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: senderId, type: 'text', text: { body: text } }),
    });
    if (!res.ok) throw new Error(`WhatsApp send failed: ${res.status}`);
  }
}
