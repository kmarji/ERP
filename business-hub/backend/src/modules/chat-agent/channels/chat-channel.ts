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
  /** True when verify() checks a provider signature; unsigned channels get extra per-IP throttling. */
  readonly signed: boolean;
  verify(req: RawRequest): boolean;
  parse(req: RawRequest): InboundMessage[];
  send(senderId: string, text: string): Promise<void>;
}
