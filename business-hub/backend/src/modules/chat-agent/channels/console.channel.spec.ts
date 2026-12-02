import { ConsoleChannel } from './console.channel';

describe('ConsoleChannel', () => {
  it('records sent messages', async () => {
    const c = new ConsoleChannel();
    await c.send('u1', 'hello');
    expect(c.sent).toEqual([{ senderId: 'u1', text: 'hello' }]);
  });

  it('verifies everything and parses the body', () => {
    const c = new ConsoleChannel();
    const req = { headers: {}, rawBody: Buffer.alloc(0), query: {}, body: { senderId: 'u', messageId: 'm', text: 't' } };
    expect(c.verify(req)).toBe(true);
    expect(c.parse(req)).toEqual([{ channel: 'console', senderId: 'u', messageId: 'm', text: 't' }]);
  });
});

describe('ConsoleChannel history', () => {
  it('keeps only the last 100 sent messages', async () => {
    const c = new ConsoleChannel();
    for (let i = 0; i < 150; i++) await c.send('u', `m${i}`);
    expect(c.sent).toHaveLength(100);
    expect(c.sent[0].text).toBe('m50');
  });
});
