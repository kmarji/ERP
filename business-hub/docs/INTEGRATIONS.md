# Integration feasibility matrix

All external integrations are adapters behind an abstract class, selected by `INTEGRATION_MODE` (default `stub`) with per-adapter overrides. Asking for a live adapter that does not exist fails at startup (`requireStub`); nothing silently pretends. Retry, backoff and dead-letter go through one BullMQ `IntegrationJob` mechanism.

| Adapter | Purpose | State today | To go live |
|---|---|---|---|
| `EInvoiceAdapter` | JoFotara e-invoicing | Stub: accepts and returns a fake reference | Confirmed API access and credentials; map `Invoice` to the official payload |
| `TaxFilingAdapter` | Tax authority return submission | Stub: no submission. A guided manual package is produced and the filing tracked | Official submission API, if one exists for the taxpayer |
| `SscAdapter` | Social security registration / termination | Stub: `submit: false`. HR submits manually and records the reference | Verified integration and legal authorization |
| `PaymentGatewayAdapter` | Online order payment (eFAWATEERcom-style) | Stub | Provider contract |
| `AggregatorAdapter` | Talabat / Careem orders and menus | Stub with a webhook intake (`/aggregators/webhook/:tenant/:connectionId`) | Partner API access per aggregator |
| `PosTerminalAdapter` | Card terminal | Stub | Terminal vendor SDK |
| `DocumentProcessingAdapter` | OCR / QR for supplier invoices | Stub reads JSON fixtures; anything else routes to a human | OCR provider |
| `LlmAdapter` | Interview scoring (advice only) | Rule-based stub; OpenRouter adapter implemented but not tested against the live API | `OPENROUTER_API_KEY`, `LLM_MODE=openrouter` |
| `StorageAdapter` | Documents | Local disk (`STORAGE_DIR`) | S3-compatible implementation |
| `ChatChannel` / `LlmChatAdapter` | Owner chat assistant (WhatsApp) | Console channel (dev/test only) and stub LLM; WhatsApp and Claude adapters implemented but untested live | Meta Business app + verified number, `CHAT_LLM_API_KEY` (see below) |
| `NotificationChannelAdapter` / `CustomerNotificationAdapter` / candidate notifier | In-app, SMS, WhatsApp, email | In-app only; others stubbed | Channel providers |

The brief does not establish official API access for JoFotara, SSC, or the aggregators. Treat every "go live" cell as needing external confirmation first.

## Owner chat assistant

Read-only Q&A for OWNER users over chat. Owners link a channel in Settings -> Chat assistant (one-time code, owner-only). Tools: `sales_summary`, `top_items`, `payments_breakdown`, `stock_levels`, `labour_hours` (scheduled minutes and headcount, totals only, no cost). Limits: 60 questions per owner per hour, 4 tool rounds per question, 62-day maximum date range. Only report data reaches the model (menu item and product names included); no personal data (employee names, phones, IBANs, national IDs).

**Config** (`backend/.env.example`): `CHAT_CHANNELS` is a comma list and defaults to empty (opt-in). `console` accepts unsigned messages, is for dev/tests only, and the app refuses to boot with it when `NODE_ENV=production`. `CHAT_LLM_MODE=stub|claude` (falls back to `INTEGRATION_MODE`, then `stub`; an unknown mode, or `claude` without `CHAT_LLM_API_KEY`, fails at boot); `claude` needs `CHAT_LLM_API_KEY`, optional `CHAT_LLM_MODEL` (default `claude-sonnet-5-5`).

**WhatsApp setup**
1. Create a Meta Business app with the WhatsApp product and a verified business number.
2. Set the webhook to `https://<host>/chat/whatsapp` (GET handshake + POST) with your own verify token; copy the app secret.
3. Set `CHAT_CHANNELS=whatsapp`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_DISPLAY_NUMBER` (shown to owners in Settings), plus `CHAT_LLM_MODE=claude` and `CHAT_LLM_API_KEY`.
4. The 24-hour window applies: the bot only replies to owner-initiated messages; there are no scheduled summaries.

**Caveats:** throttles are in memory (per process, reset on restart); replies are fire-and-forget, so in-flight messages are lost on restart. Real WhatsApp delivery and the live Claude call are untested on hardware/live APIs. The Settings -> Chat assistant tab and the owner link flow have not been run in a browser.

**Adding a channel:** implement `ChatChannel` in `chat-agent/channels`, register it in the factory in `chat-agent.module.ts`, add its name to `CHAT_CHANNELS`. Set `signed = true` only if `verify()` checks a provider signature; unsigned channels additionally get per-IP link throttling.
