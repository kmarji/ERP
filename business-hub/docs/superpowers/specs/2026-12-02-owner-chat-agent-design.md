# Owner chat agent (read-only reports over WhatsApp and other chat apps)

Status: approved design, no code yet. Next step: implementation plan.

## Intent and why
The owner wants to open WhatsApp (or any DM tool), write "show me yesterday's sales", and get the report back. Today Business Hub has no inbound chat and no agent. Telegram is blocked in Jordan, so WhatsApp is the first channel. Other channels (Telegram, Slack, Discord) must be easy to add later.

## Goals
- Owner links their chat identity once, then asks report questions in plain English or Arabic and gets a short text answer.
- One generic channel interface; adding a channel is one adapter file (about 50 lines).
- Read-only: there is no write path.
- Every question and answer is audited.
- Owner can connect, unlink and understand the feature from inside the app (see "In-app guide").

## Non-goals
MCP server, write actions (orders, approvals, postings), voice notes, images, group chats, adapters for channels we cannot test yet (Telegram, Slack, Discord are specified by the interface but not built now).

## Anti-goals (failure even if it works)
- An agent reaching owner-only approvals or the payroll separation-of-duties rules.
- Personal data (names, phones, IBANs, national IDs) sent to the external model.
- An unlinked or unknown sender getting any business data.
- The model producing numbers itself instead of quoting report output.

## Approaches considered
1. MCP server inside the backend: reuses nothing a chat bot needs and does not give WhatsApp access; rejected.
2. Key auth plus separate MCP package: right for connecting Claude Desktop, wrong for WhatsApp; deferred, can be added later on top of the same report tools.
3. **Chosen:** channel adapters + linked identity + fixed read-only report tools + LLM adapter. The owner picked this after the channel discussion.

## Design

### Channel adapter (`src/modules/chat-agent/channels/`)
```ts
interface ChatChannel {
  readonly name: string;                         // 'whatsapp' | 'console' | later 'telegram' ...
  verify(req: RawRequest): boolean;              // webhook signature check
  parse(req: RawRequest): InboundMessage[];      // { channel, senderId, messageId, text }
  send(senderId: string, text: string): Promise<void>;
}
```
Stub-first like the other integrations (`adapter-mode.ts`, `INTEGRATIONS.md`): `console` adapter records what would be sent, used in tests and local demos. `whatsapp` adapter uses the Meta WhatsApp Cloud API (webhook verify token + `X-Hub-Signature-256` HMAC check; send via the messages endpoint). Credentials in env/config, never in code.

Entry point: `POST /chat/:channel` (plus the GET verification handshake WhatsApp requires). Public route (no JWT), protected by `verify`. Deduplicate by `messageId` (providers retry). Respond 200 fast; process via the existing BullMQ queue.

### Identity and linking
- New table `ChatLink { id, tenantId, userId, channel, senderId, createdAt, revokedAt }`, unique on `(channel, senderId)`.
- New table `ChatLinkCode { codeHash, tenantId, userId, expiresAt, usedAt }`. Code is 8 characters, valid 10 minutes, single use, stored hashed.
- Owner, logged in, taps "Link chat" in Settings, gets a code, sends `LINK <code>` from their chat app. The adapter delivers the sender id; the backend binds `(channel, senderId)` to that user.
- Only OWNER can create a link in v1. Unlinked senders get one fixed reply ("This number is not linked. Open Settings → Chat assistant in Business Hub.") and nothing else; rate-limit replies per sender.
- Unlink from Settings sets `revokedAt` immediately. A user who is deactivated loses chat access at once (check the user is active on every message).

### Agent
- On a linked message, run the request inside the linked user's tenant context and branch scope (same mechanism the controllers use), so existing role/branch rules apply.
- LLM adapter (`LlmChatAdapter`, stub + Claude API implementation) receives the question and a fixed tool list. Default model: Claude via the API; the adapter keeps the vendor swappable.
- Tools (all read-only, each a thin call into an existing service; exact service methods are for the builder to find): `sales_summary(from,to,branch?)`, `top_items(from,to,branch?)`, `stock_levels(branch?, lowOnly?)`, `labour_cost(from,to,branch?)`, `payments_breakdown(from,to,branch?)`. Dates resolved by the tool layer in the tenant timezone (Asia/Amman); "yesterday" is resolved to a date range before the report runs.
- The model never gets SQL or free-form data access, and tool results contain aggregates only (no employee or customer names, phones, IBANs, national IDs). A unit test asserts the tool outputs carry none of those fields.
- Reply is composed from tool output and kept short, plain text (no tables), in the language the owner wrote. Money shown with 3 decimals as JOD like elsewhere in the app. Amounts are formatted by code from the tool output; the model writes only the surrounding wording. If a question matches no tool, reply with the list of things it can answer.
- Cap tool-call rounds per message (default 4) and per-owner messages per hour (default 60) to bound cost.

### Audit
Each exchange writes an audit event (user, channel, question text, tools called with arguments, success/failure). Audit events are append-only already.

### Read-only guarantee
The tool list contains no write tools and the agent code path never imports a service write method. A test enumerates registered tools and fails if one is not on the allowlist.

## Constraints
- Prisma schema change for `ChatLink` and `ChatLinkCode`: follow the repo's migration procedure; both tables are tenant-scoped through `prisma.db`.
- WhatsApp business-initiated messages need Meta-approved templates; v1 only replies to owner-initiated messages inside the 24h window. Scheduled daily summaries are out of scope.
- WhatsApp setup needs a verified Meta business number; this is an account step for the user, not code. Until then the console stub is the tested path.
- Tax/payroll values remain unverified placeholders; no payroll or tax tools in v1.

## In-app guide (required deliverable)
A "Chat assistant" section in the back-office `Settings.tsx` (new component, English and Arabic, matching how the page handles language today). It has:
1. **Status**: linked chats (channel, masked sender, date) with an Unlink button; a "Link a chat" button.
2. **Link flow**: choose channel (only channels that are configured appear), shows the one-time code, its 10-minute countdown, and the exact message to send.
3. **How to connect (shown on the page)**:
   1. Open WhatsApp and start a chat with the Business Hub number shown here.
   2. Tap "Link chat" above and copy the code.
   3. Send `LINK <code>` to that number. You will get "Linked" back.
   4. Now ask in your own words, for example "show me yesterday's sales", "top 5 items this week", "what is low in stock", "labour cost this month".
   5. Answers come from your own data in Business Hub, read-only: the assistant cannot change anything.
4. **Good to know**: only owners can link; the code works once and expires in 10 minutes; unlink any time here; each question is recorded in the audit log; if a message is not answered, check that the number still shows as linked.
5. If no channel is configured, the section says so and tells the owner to ask whoever manages the server to set the WhatsApp credentials (names of the env vars listed in `docs/INTEGRATIONS.md`).

Also add a "Chat assistant" row to `docs/INTEGRATIONS.md` and a short setup section for WhatsApp (Meta app, number, webhook URL `/chat/whatsapp`, verify token, app secret).

## Testing
- Unit: each tool returns aggregates only; allowlist test; link code expiry/single use/hash; adapter `parse`/`verify` for WhatsApp with a recorded payload.
- E2E (console adapter): unlinked sender gets no data; link flow; "yesterday's sales" returns the same number as the Sales report endpoint; unlink and deactivated user stop answers; duplicate `messageId` processed once; branch-scoped user gets only their branch.
- Frontend builds (`npm run build`). Not verifiable here: real WhatsApp delivery and the Claude API call, to be tested by the user with their Meta number and API key.

## Left to the builder
Exact service methods behind each tool, queue wiring, prompt wording, Arabic copy review, config names, and the Settings component layout.

## Calls I made (not discussed with the owner)
- Owner-only linking in v1 (other roles later if asked).
- 8-character code, 10-minute expiry, 4 tool rounds, 60 messages/hour limits.
- Claude API as the default model, aggregates only sent to it.
- Money amounts formatted by code, not by the model.
