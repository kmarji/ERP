import { createHmac } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { RawRequest } from './chat-channel';
import { WhatsAppChannel } from './whatsapp.channel';

const env = {
  WHATSAPP_APP_SECRET: 'sek',
  WHATSAPP_PHONE_NUMBER_ID: '555',
  WHATSAPP_ACCESS_TOKEN: 'tok',
  WHATSAPP_VERIFY_TOKEN: 'vt',
};
const make = (e: Record<string, string> = env) => new WhatsAppChannel(new ConfigService(e));
const payload = (msg: any) => ({ entry: [{ changes: [{ value: { messages: [msg] } }] }] });
const sign = (raw: Buffer, secret = 'sek') => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
const req = (body: any, sig?: string): RawRequest => {
  const rawBody = Buffer.from(JSON.stringify(body));
  return { headers: sig === undefined ? {} : { 'x-hub-signature-256': sig }, rawBody, query: {}, body };
};
const text = { from: '962791234567', id: 'wamid.X', type: 'text', text: { body: 'hi' } };

describe('WhatsAppChannel', () => {
  it('verifies signatures', () => {
    const raw = Buffer.from(JSON.stringify(payload(text)));
    const ok = { ...req(payload(text)), rawBody: raw };
    expect(make().verify({ ...ok, headers: { 'x-hub-signature-256': sign(raw) } })).toBe(true);
    expect(make().verify({ ...ok, headers: { 'x-hub-signature-256': sign(raw, 'bad') } })).toBe(false);
    expect(make().verify({ ...ok, headers: { 'x-hub-signature-256': 'sha256=ab' } })).toBe(false);
    expect(make().verify({ ...ok, headers: {} })).toBe(false);
    expect(make({ ...env, WHATSAPP_APP_SECRET: '' }).verify({ ...ok, headers: { 'x-hub-signature-256': sign(raw) } })).toBe(false);
  });

  it('parses text messages and skips others', () => {
    expect(make().parse(req(payload(text)))).toEqual([
      { channel: 'whatsapp', senderId: '962791234567', messageId: 'wamid.X', text: 'hi' },
    ]);
    expect(make().parse(req(payload({ from: '1', id: 'w', type: 'image' })))).toEqual([]);
    expect(make().parse(req({ entry: [{ changes: [{ value: { statuses: [{}] } }] }] }))).toEqual([]);
  });

  it('handshakes only for the right token', () => {
    const q = (t: string) => ({ 'hub.mode': 'subscribe', 'hub.verify_token': t, 'hub.challenge': 'c123' });
    expect(make().handshake(q('vt'))).toBe('c123');
    expect(make().handshake(q('no'))).toBeNull();
  });

  it('handshake rejects wrong mode, unset token, and odd lengths', () => {
    const q = { 'hub.mode': 'unsubscribe', 'hub.verify_token': 'vt', 'hub.challenge': 'c' };
    expect(make().handshake(q)).toBeNull();
    expect(make().handshake({ ...q, 'hub.mode': 'subscribe', 'hub.verify_token': 'v' })).toBeNull();
    expect(make({ ...env, WHATSAPP_VERIFY_TOKEN: '' }).handshake({ ...q, 'hub.mode': 'subscribe', 'hub.verify_token': '' })).toBeNull();
  });

  it('parse tolerates odd webhook shapes', () => {
    const p = (body: any) => make().parse({ headers: {}, rawBody: Buffer.alloc(0), query: {}, body });
    expect(p({ entry: {} })).toEqual([]);
    expect(p({ entry: 'x' })).toEqual([]);
    expect(p({ entry: [{ changes: 5 }] })).toEqual([]);
    expect(p({ entry: [{ changes: [{ value: { messages: 'x' } }] }] })).toEqual([]);
    expect(p(undefined)).toEqual([]);
    expect(p(payload({ from: 1, id: 'w', type: 'text', text: { body: 'hi' } }))).toEqual([]);
    expect(p(payload({ from: '1', id: '', type: 'text', text: { body: 'hi' } }))).toEqual([]);
    expect(p(payload({ from: '1', id: 'w', type: 'text', text: { body: 5 } }))).toEqual([]);
  });

  it('sends via the Graph API and throws on non-2xx', async () => {
    const f = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    (global as any).fetch = f;
    await make().send('962791234567', 'yo');
    expect(f.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal); // a hung Graph call must not stall the owner's queue
    expect(f).toHaveBeenCalledWith('https://graph.facebook.com/v21.0/555/messages', {
      signal: expect.anything(),
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: '962791234567', type: 'text', text: { body: 'yo' } }),
    });
    f.mockResolvedValue({ ok: false, status: 401 });
    await expect(make().send('1', 'x')).rejects.toThrow(/401/);
  });
});
