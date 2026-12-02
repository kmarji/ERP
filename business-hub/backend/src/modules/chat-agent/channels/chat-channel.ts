export interface RawRequest {
  headers: Record<string, string | undefined>;
  rawBody: Buffer;
  query: Record<string, string | undefined>;
  body: any;
}

export interface InboundMessage {
  channel: string;
  senderId: string;
  messageId: string;
  text: string;
}

export interface ChatChannel {
  readonly name: string;
  verify(req: RawRequest): boolean;
  parse(req: RawRequest): InboundMessage[];
  send(senderId: string, text: string): Promise<void>;
}
