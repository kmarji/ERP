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
