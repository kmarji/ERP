# Owner Chat Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner links their WhatsApp number once, then asks report questions ("show me yesterday's sales") in chat and gets a short read-only answer; other chat apps plug in through one small adapter interface.

**Architecture:** A new Nest module `chat-agent` with a public webhook `POST /chat/:channel`. A `ChatChannel` adapter (console stub + WhatsApp Cloud API) verifies and parses messages. A linked `(channel, senderId)` maps to an owner user; the message runs inside that user's tenant context. An `LlmChatAdapter` (rule-based stub + Claude over `fetch`) chooses among a fixed allowlist of read-only report tools that call existing services and return aggregates only.

**Tech Stack:** NestJS 10, Prisma 5 (PostgreSQL), BullMQ (existing integration queue), Node `crypto` and global `fetch` (no new dependency), React + Vite back-office.

**Spec:** `business-hub/docs/superpowers/specs/2026-12-02-owner-chat-agent-design.md`

## Global Constraints
- Read-only: no write tools; an allowlist test fails if a tool outside the list is registered.
- Only OWNER can link a chat. Link code: 8 characters, valid 10 minutes, single use, stored hashed (SHA-256).
- Limits: 4 tool rounds per message; 60 questions per owner per hour.
- Nothing personal (names, phones, IBANs, national IDs, wages) in tool output or sent to the model; amounts formatted by code, 3 decimals, JOD.
- Dates in `Asia/Amman` (`ammanToday` in `src/common/time.ts`).
- Stub-first: `console` channel and `stub` LLM are the tested defaults; modes via `adapterMode(config, 'chat_llm')` / `CHAT_CHANNELS` (comma list, default `console`).
- Money is `Decimal(18,3)`, use `.gt(0)`; tenant scoping via `prisma.db`, `prisma.raw` only for the cross-tenant link lookup; create calls pass `tenantId: ''`.
- Schema change: `prisma migrate dev`, else `migrate diff --script` into a migration folder then `migrate deploy`.
- Backend commands from `business-hub/backend`: `npm test`, `npx jest --config ./test/jest-e2e.json --forceExit` (run `docker compose stop backend` first), `npm run typecheck && npm run lint:schema`.
- User-facing strings in the back-office go through `t()` with Arabic entries in `frontend/src/lib/i18n.tsx`.

## Review Focus
- Duplicate webhook delivery (same `messageId`) must answer once. Pinned in Task 5.
- Unlinked, revoked or deactivated-user senders get no data, only the fixed reply. Pinned in Task 5.
- Bad or missing webhook signature is rejected before any parsing or DB access. Pinned in Task 2 and 5.
- A reused or expired link code fails with the same generic reply as a wrong code. Pinned in Task 4.
- The model asks for a tool not on the allowlist, or loops past 4 rounds: the reply falls back to the capability list. Pinned in Task 3.

---

### Task 1: Schema for links, codes and seen messages

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/<timestamp>_chat_agent/migration.sql` (generated)

**Interfaces:**
- Produces Prisma models (all `tenantId`-scoped except as noted):
  - `ChatLink { id, tenantId, userId, channel, senderId, createdAt, revokedAt? }`, `@@unique([channel, senderId])`.
  - `ChatLinkCode { id, tenantId, userId, codeHash @unique, expiresAt, usedAt? }`.
  - `ChatSeenMessage { id, channel, messageId, createdAt }`, `@@unique([channel, messageId])`, no tenant (written before the sender is resolved; plan addition for webhook de-duplication).
- A revoked link keeps its row; relinking the same `(channel, senderId)` after revoke updates that row (`revokedAt = null`, new `userId`).

- [ ] **Step 1:** Add the three models; add `ChatLink` and `ChatLinkCode` to whatever list the tenant extension uses to scope models (find it in `src/common/prisma/`; `ChatSeenMessage` must be excluded).
- [ ] **Step 2:** Generate and apply the migration per the schema-change rule; run `npm run typecheck && npm run lint:schema`. Expected: both pass.
- [ ] **Step 3: Commit** `feat(chat): schema for chat links, link codes, seen messages`.

### Task 2: Channel interface, console stub, WhatsApp adapter

**Files:**
- Create: `backend/src/modules/chat-agent/channels/chat-channel.ts`, `console.channel.ts`, `whatsapp.channel.ts`
- Test: `backend/src/modules/chat-agent/channels/whatsapp.channel.spec.ts`, `console.channel.spec.ts`

**Interfaces:**
- Produces:
```ts
export interface RawRequest { headers: Record<string, string | undefined>; rawBody: Buffer; query: Record<string, string | undefined>; body: any }
export interface InboundMessage { channel: string; senderId: string; messageId: string; text: string }
export interface ChatChannel {
  readonly name: string;
  verify(req: RawRequest): boolean;
  parse(req: RawRequest): InboundMessage[];
  send(senderId: string, text: string): Promise<void>;
}
export class ConsoleChannel implements ChatChannel { sent: { senderId: string; text: string }[] }   // verify() true; parse reads body {senderId,messageId,text}
export class WhatsAppChannel implements ChatChannel { constructor(config: ConfigService) }
```
- `WhatsAppChannel` config: `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`. Also exposes `handshake(query): string | null` for the GET verification (`hub.mode=subscribe`, `hub.verify_token` match returns `hub.challenge`).

- [ ] **Step 1: Write failing tests** in `whatsapp.channel.spec.ts` using a recorded Cloud API payload (`entry[0].changes[0].value.messages[0] = { from: '962791234567', id: 'wamid.X', type: 'text', text: { body: 'hi' } }`): `verify` true with correct `X-Hub-Signature-256` (`sha256=` + HMAC-SHA256 of rawBody with app secret), false for wrong signature, false when header missing, false when secret unset; `parse` returns one `InboundMessage` `{channel:'whatsapp', senderId:'962791234567', messageId:'wamid.X', text:'hi'}`; `parse` skips non-text messages and status callbacks (no `messages` key) returning `[]`; `handshake` returns the challenge only for the right token. `console.channel.spec.ts`: `send` records into `sent`.
- [ ] **Step 2:** Run `npx jest src/modules/chat-agent/channels` → FAIL (modules missing).
- [ ] **Step 3: Implement** the interface and both adapters. Compare signatures with `crypto.timingSafeEqual` (equal-length buffers only). `send` posts to `https://graph.facebook.com/v21.0/<phoneNumberId>/messages` with `fetch`, body `{ messaging_product:'whatsapp', to, type:'text', text:{ body } }`, throws on non-2xx.
- [ ] **Step 4:** Run the same command → PASS.
- [ ] **Step 5: Commit** `feat(chat): channel interface, console and WhatsApp adapters`.

### Task 3: Report tools and LLM adapter

**Files:**
- Create: `backend/src/modules/chat-agent/report-tools.ts`, `llm-chat.adapter.ts`
- Test: `backend/src/modules/chat-agent/report-tools.spec.ts`, `llm-chat.adapter.spec.ts`

**Interfaces:**
- Consumes: `PosReportsService.sales({from,to,branchId})` (`src/modules/pos/pos-reports.service.ts`; add it to `PosModule` exports), `InventoryService.stock({locationId})`, the low-stock par rule model near `schema.prisma:1051` (`minQtyBase`), `SchedulesService.summary(from,to)`, `ammanToday`/`dateOnly` from `src/common/time.ts`.
- Produces:
```ts
export interface ToolDef { name: string; description: string; params: Record<string, 'date' | 'string' | 'boolean'>; run(args: Record<string, unknown>): Promise<unknown> }
export const TOOL_ALLOWLIST = ['sales_summary','top_items','payments_breakdown','stock_levels','labour_hours'] as const;
@Injectable() export class ReportTools { constructor(reports: PosReportsService, inventory: InventoryService, schedules: SchedulesService, prisma: PrismaService); list(): ToolDef[]; resolveRange(phrase: string): { from: string; to: string } | null }
export interface ChatTurnResult { text: string }
export abstract class LlmChatAdapter { abstract answer(question: string, tools: ToolDef[], lang: 'en'|'ar'): Promise<ChatTurnResult> }
export class StubChatAdapter extends LlmChatAdapter {}      // keyword router, deterministic
export class ClaudeChatAdapter extends LlmChatAdapter {}    // fetch to https://api.anthropic.com/v1/messages, model from CHAT_LLM_MODEL (default 'claude-sonnet-5-5'), key CHAT_LLM_API_KEY
```
- Tools: `sales_summary(from,to,branchId?)` → `{orders,total,tax,refundsTotal,netAfterRefunds,averageOrder,byChannel}`; `top_items(from,to,branchId?)` → `[{name,qty,total}]` (max 10); `payments_breakdown(from,to,branchId?)` → `[{method,amount}]`; `stock_levels(lowOnly?)` → `[{product,unit,qty,minQty?}]` (max 25, lowest first); `labour_hours(from,to)` → `{employees,scheduledMinutes,expectedOvertimeMinutes}` only totals, no employee ids. **Deviation from the spec:** `labour_cost` becomes `labour_hours` because no cost report exists and payroll values are unverified placeholders; say so in the final summary to the user.
- `resolveRange` handles `today`, `yesterday`, `this week`, `last week`, `this month`, `last month`, and ISO dates, in Amman time.
- `ClaudeChatAdapter` runs a tool loop of at most 4 rounds; sends only the question, tool schemas and tool results; system prompt: answer only from tool results, never invent numbers, reply in the user's language, plain text, no tables. Numbers in the final text must come from tool results: after the model answers, the adapter appends nothing itself; instead tool results already contain preformatted strings (`"1,234.500 JOD"`) the prompt tells the model to quote verbatim.
- Fallback text when no tool matches, a disallowed tool is requested or rounds run out: a fixed capability list (EN/AR).

- [ ] **Step 1: Write failing tests.** `report-tools.spec.ts`: registered tool names equal `TOOL_ALLOWLIST` exactly; for each tool, with mocked services returning rows that include `employeeName`, `phone`, `iban`, `nationalId`, `wage` fields, the JSON of the result contains none of those keys; `resolveRange('yesterday')` with a fixed clock at 2026-12-02T21:30:00Z (already 3 Dec in Amman) returns `2026-12-02` for both ends; `resolveRange('last week')` matches the schedule week start from the same fixed clock. `llm-chat.adapter.spec.ts`: `StubChatAdapter.answer('show me yesterday\'s sales', ...)` calls `sales_summary` with yesterday's range and returns text containing the formatted total; `answer('top 5 items this week')` calls `top_items`; an unknown question returns the capability list; a `ClaudeChatAdapter` with a mocked `fetch` that requests tool `delete_everything` returns the capability list and never calls any tool; a mock that keeps requesting tools stops after 4 rounds.
- [ ] **Step 2:** Run `npx jest src/modules/chat-agent` → FAIL.
- [ ] **Step 3: Implement** `ReportTools` (thin wrappers; format money with `money()` from `src/common/money.ts`), `StubChatAdapter` (keyword routing for sales/top/stock/low/labour/hours/payments, EN and Arabic keywords مبيعات، أمس، المخزون، ساعات), and `ClaudeChatAdapter`. Export `PosReportsService` from `PosModule`.
- [ ] **Step 4:** Run the same command → PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(chat): read-only report tools and LLM adapters`.

### Task 4: Link service

**Files:**
- Create: `backend/src/modules/chat-agent/chat-link.service.ts`
- Test: `backend/src/modules/chat-agent/chat-link.service.spec.ts` (mock Prisma, matching how existing `*.service` specs are done)

**Interfaces:**
- Consumes: `PrismaService` (`db`, `raw`), `AuditService.record`, `loadRequestUser` (`src/modules/auth/request-user.ts`).
- Produces:
```ts
@Injectable() export class ChatLinkService {
  createCode(userId: string): Promise<{ code: string; expiresAt: Date }>;              // tenant context active; user must hold OWNER, else ForbiddenException
  redeem(channel: string, senderId: string, code: string): Promise<boolean>;            // no tenant context; uses prisma.raw; false for wrong/expired/used
  resolve(channel: string, senderId: string): Promise<{ tenantId: string; user: RequestUser } | null>; // null if no link, revoked, or user inactive
  list(): Promise<{ id: string; channel: string; senderMasked: string; createdAt: Date }[]>;           // active links of the current user's tenant
  revoke(id: string): Promise<void>;
}
```
- `senderMasked` keeps the last 3 characters (`••••567`). Code alphabet excludes `0 O 1 I`. Redeeming marks `usedAt` atomically (`updateMany where usedAt null` and check count), upserts the link, writes audit `chat.linked`; revoke writes `chat.unlinked`.

- [ ] **Step 1: Write failing tests:** `redeem` succeeds once then returns false on reuse; false after `expiresAt`; false for an unknown code; stored value is the SHA-256 hash, never the plain code; `createCode` by a non-owner throws; `resolve` returns null after `revoke`; `resolve` returns null when the user is inactive (`loadRequestUser` returns null); relinking a revoked sender works.
- [ ] **Step 2:** Run `npx jest src/modules/chat-agent/chat-link` → FAIL.
- [ ] **Step 3: Implement** with `randomInt`-based code generation and `createHash('sha256')`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `feat(chat): link codes and sender resolution`.

### Task 5: Agent service, webhook controller, module wiring

**Files:**
- Create: `backend/src/modules/chat-agent/chat-agent.service.ts`, `chat-agent.controller.ts`, `chat-agent.module.ts`
- Modify: `backend/src/app.module.ts`, `backend/src/main.ts` (`NestFactory.create(AppModule, { rawBody: true })`), `backend/test/helpers.ts` (`mod.createNestApplication({ rawBody: true })`)
- Test: `backend/test/m19-chat-agent.e2e-spec.ts`

**Interfaces:**
- Consumes: Tasks 2–4; the integration queue pattern in `src/modules/integrations/integrations.service.ts` for async processing; `runWithTenant` (`src/common/tenancy/tenant-context.ts`).
- Produces:
```ts
@Injectable() export class ChatAgentService {
  handle(msg: InboundMessage, channel: ChatChannel): Promise<void>;  // the whole pipeline below
}
// Controller (public, @SkipThrottle on the webhook):
//  GET  /chat/:channel          → WhatsApp handshake (404 for channels without one)
//  POST /chat/:channel          → verify → parse → de-dupe → enqueue/handle → 200 {}
//  Owner API (JWT, @Roles('OWNER')):
//  POST /chat/link-code         → { code, expiresAt }
//  GET  /chat/links             → list()
//  DELETE /chat/links/:id       → revoke()
//  GET  /chat/channels          → { channels: string[], contact: Record<string,string|undefined> } (enabled channels from CHAT_CHANNELS, plus the display number from WHATSAPP_DISPLAY_NUMBER)
```
- `handle` order: text starting `LINK ` → `redeem` (reply "Linked. Ask me about sales, top items, stock or hours." or the generic failure); else `resolve` → null → fixed unlinked reply (max once per minute per sender, in-memory map); else check 60/hour via audit count of `chat.question` for that user; then `runWithTenant(tenantId, …, user)` → `LlmChatAdapter.answer` → `channel.send` → audit `chat.question` with `{ question, toolsCalled, outcome }`. Any thrown error: log, send "Sorry, I could not get that report right now.", audit with outcome `FAILURE`. Unknown `:channel` or channel not in `CHAT_CHANNELS` → 404. Processing is async via the queue; when `CHAT_INLINE=1` (set in `test/setup-env.ts`) it runs inline so tests are deterministic. Route and webhook paths are the audit interceptor's existing concern; do not log message text anywhere except the `chat.question` audit event.

- [ ] **Step 1: Write failing e2e tests** using `createApp`, `newTenant`, and the console channel (`POST /chat/console` with `{senderId,messageId,text}`; read replies from the `ConsoleChannel` instance via `app.get(ConsoleChannel).sent`): (a) unlinked sender gets the fixed reply and no business data; (b) owner `POST /chat/link-code`, sender sends `LINK <code>`, gets "Linked"; reusing the code fails; (c) after a completed order is created with the fixtures in `test/pos-fixtures.ts`, "show me yesterday's sales"/"today's sales" returns the same `total` as `GET /pos/reports/sales`; (d) same `messageId` sent twice produces one reply and one audit event; (e) revoke via `DELETE /chat/links/:id` stops answers; deactivating the user stops answers; (f) non-owner `POST /chat/link-code` is 403; (g) WhatsApp webhook with a bad `X-Hub-Signature-256` is 401/403 and `CHAT_CHANNELS` without `whatsapp` makes `/chat/whatsapp` 404; (h) the 61st question within an hour gets the rate-limit reply; (i) every question writes a `chat.question` audit row containing the question text and tool names.
- [ ] **Step 2:** `docker compose stop backend`, then `npx jest --config ./test/jest-e2e.json --forceExit test/m19-chat-agent` → FAIL.
- [ ] **Step 3: Implement** service, controller, module (imports `PosModule`, `InventoryModule`, `WorkforceModule`, `AuditModule`, `IntegrationsModule` as needed; provider factory selects channels from `CHAT_CHANNELS` and the LLM adapter from `adapterMode(config,'chat_llm')`: `stub` → `StubChatAdapter`, `claude` → `ClaudeChatAdapter`), register in `app.module.ts`. De-dupe by inserting into `ChatSeenMessage` and treating a unique violation as "already handled".
- [ ] **Step 4:** Run the e2e file → PASS; then the whole e2e suite and `npm test` to confirm nothing else broke (the `rawBody` change touches every test app).
- [ ] **Step 5: Commit** `feat(chat): webhook, agent pipeline and owner link API`.

### Task 6: Settings UI with in-app connection guide

**Files:**
- Create: `frontend/src/pages/ChatAssistant.tsx`
- Modify: `frontend/src/pages/Settings.tsx` (add tab `'Chat assistant'` to `TABS`, render the component), `frontend/src/lib/i18n.tsx` (Arabic strings)

**Interfaces:**
- Consumes: `GET /chat/channels`, `GET /chat/links`, `POST /chat/link-code`, `DELETE /chat/links/:id` (Task 5); `api`, `useQuery`/`useMutation`, and `Card`, `Button`, `Table`, `Empty`, `ErrorBox` from `components/ui`.
- Produces: `export default function ChatAssistant()`.

- [ ] **Step 1:** Build the component with: linked-chats table (channel, masked sender, date, Unlink button); a "Link a chat" button that shows the code, a 10-minute countdown, and the exact text to send (`LINK <code>`) plus the business number from `/chat/channels`; and the guide card with these steps verbatim: 1. Open WhatsApp and start a chat with the Business Hub number shown here. 2. Tap "Link a chat" and copy the code. 3. Send `LINK <code>` to that number. You will get "Linked" back. 4. Now ask in your own words, for example "show me yesterday's sales", "top 5 items this week", "what is low in stock", "scheduled hours this week". 5. Answers come from your own data in Business Hub, read-only: the assistant cannot change anything. Plus a "Good to know" list: only owners can link; the code works once and expires in 10 minutes; unlink any time here; every question is recorded in the audit log; if a message is not answered check the number still shows as linked. When `channels` is empty show: "No chat app is set up yet. Ask whoever manages your server to set the WhatsApp details (see Integrations guide)." All text through `t()`; add Arabic translations for every string; render the guide for both directions (RTL is handled by `dir` already).
- [ ] **Step 2:** Run `cd frontend && npm run build`. Expected: build succeeds with no type errors.
- [ ] **Step 3:** Add the tab to `Settings.tsx`; rebuild.
- [ ] **Step 4: Commit** `feat(chat): Settings chat assistant tab with connection guide`. Note for the final summary: the UI has not been opened in a browser (same standing caveat as the rest of the app).

### Task 7: Docs and wrap-up

**Files:**
- Modify: `business-hub/docs/INTEGRATIONS.md`, `business-hub/MEMORY.md`, `business-hub/backend/.env.example` (if present, else the docker env file the other keys live in)

- [ ] **Step 1:** Add a "Chat assistant" row to the adapter table and a WhatsApp setup section: create a Meta app and WhatsApp Business number, set webhook URL `https://<host>/chat/whatsapp` and verify token, copy the app secret, then set `CHAT_CHANNELS=whatsapp`, `WHATSAPP_APP_SECRET`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_DISPLAY_NUMBER`, and `CHAT_LLM_MODE=claude`, `CHAT_LLM_API_KEY`, `CHAT_LLM_MODEL`. State the 24-hour reply window and that real delivery and the Claude call are untested on hardware. Add "how to add a channel" (implement `ChatChannel`, register in the module factory, add to `CHAT_CHANNELS`).
- [ ] **Step 2:** Add a `MEMORY.md` entry: chat agent decisions, `labour_hours` instead of cost, `CHAT_INLINE` for tests, unverified WhatsApp/Claude paths.
- [ ] **Step 3:** Run `npm run typecheck && npm run lint:schema && npm test`, then the full e2e suite. Expected: all green (previous baseline 61 unit + 159 e2e plus the new tests).
- [ ] **Step 4: Commit** `docs(chat): integration setup and memory notes`.

---

## Self-review
- Spec coverage: channel interface and adapters (T2), identity and linking (T1, T4), agent and tools (T3, T5), audit (T5), read-only allowlist (T3), in-app guide (T6), docs (T7), tests per spec (T2–T5). The spec's `labour_cost` tool is replaced by `labour_hours` (flagged). Added `ChatSeenMessage` table for de-duplication.
- Names consistent across tasks: `ChatChannel`, `InboundMessage`, `ReportTools`, `LlmChatAdapter`, `ChatLinkService.createCode/redeem/resolve/list/revoke`, endpoints `/chat/link-code`, `/chat/links`, `/chat/channels`.
- Branch scope: tools accept an optional `branchId` but v1 is owner-only, so no branch narrowing is applied; revisit if non-owner linking is added.
