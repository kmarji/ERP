import { ChatChannel, InboundMessage, RawRequest } from './chat-channel';

/** Dev/test channel: no signature check, records outbound messages. */
export class ConsoleChannel implements ChatChannel {
  readonly name = 'console';
  sent: { senderId: string; text: string }[] = [];

  verify(_req: RawRequest): boolean {
    return true;
  }

  parse(req: RawRequest): InboundMessage[] {
    const { senderId, messageId, text } = req.body ?? {};
    return [{ channel: this.name, senderId, messageId, text }];
  }

  async send(senderId: string, text: string): Promise<void> {
    this.sent.push({ senderId, text });
  }
}
