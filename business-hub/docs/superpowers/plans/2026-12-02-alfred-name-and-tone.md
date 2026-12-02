# ALFRED name and tone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The product is called ALFRED wherever a person reads a name, and the chat assistant speaks in Alfred's voice.

**Architecture:** Text-only change in two commits: (1) visible name, (2) chat tone and the Settings tab label. No logic, schema or API change.

**Tech Stack:** NestJS backend strings, React back-office i18n dict, Capacitor POS app config.

**Spec:** Short design approved in conversation on 2026-12-02 (no separate doc); source brief `/Docker/Kamel/ClaudeApp/ALFRED.pdf` (pages 8-9: pillars, voice "Clear, calm, concise and confident. Explain rather than overwhelm"; promise "The owner leads. Alfred makes people more capable").

## Global Constraints
- Name only and tone only. No logo, colors or fonts (they are an agency job).
- DO NOT rename: Docker project/service/db names (`business-hub`, `business_hub`), the repo folder, npm package names, Capacitor `appId` / bundle ids, env var names, localStorage keys (`bh_lang` etc.), the Prisma schema comment, historical spec/plan files under `docs/superpowers/`.
- The brand is written `ALFRED` as a product name in titles and docs; the assistant calls itself `Alfred` in chat (the brief uses both: "ALFRED." wordmark, "Just ask Alfred").
- Voice: calm, concise, discreet, no emojis, no exclamation marks, no robot wording.
- Every new user-facing string goes through `t()` with an Arabic entry in `frontend/src/lib/i18n.tsx`; Arabic must be natural Modern Standard Arabic in the same voice.
- Generated native copies (`pos-app/android/app/src/main/assets/**`, `pos-app/ios/App/App/public/**`) are NOT edited by hand; note in the report that the native apps need `npx cap sync` and a rebuild to show the new name.
- Backend commands from `business-hub/backend`: `npm test`, `npm run typecheck`, `npx jest --config ./test/jest-e2e.json --forceExit test/m19-chat-agent` (needs docker postgres + redis, `docker compose stop backend` first; do not pkill jest). Expected full-suite baseline: only the 2 known e2e failures (m6a-recruitment, m10-portal).

## Review Focus
- A reply string changed in the service but not in a test constant or the other language: every `REPLIES` key keeps both `en` and `ar`, and tests still compare exact strings. Pinned in Task 2.
- Settings tab identity: `TABS` entry, the `tab ===` checks and the i18n key must all use the same new label, or the tab renders blank. Pinned in Task 2.
- A rename that touches an identifier (bundle id, db name, storage key) instead of display text. Pinned in Task 1 by a grep check.
- Arabic strings missing for a changed English string (falls back to English silently). Pinned in Task 2.
- The Claude persona line must not weaken the existing rules (answer only from tool results, quote money strings verbatim). Pinned in Task 2.

---

### Task 1: Rename the visible product name to ALFRED

**Files (replace the display text "Business Hub" / "Business Hub POS" with "ALFRED" / "ALFRED POS"):**
- Modify: `frontend/index.html` (title), `frontend/src/pages/Login.tsx` (h1), `frontend/src/components/Layout.tsx` (sidebar title)
- Modify: `pos-app/index.html`, `pos-app/src/pages/Login.tsx`, `pos-app/src/pages/Branch.tsx` (receipt test title), `pos-app/public/manifest.webmanifest`, `pos-app/capacitor.config.ts` (`appName` only), `pos-app/android/app/src/main/res/values/strings.xml` (both strings), `pos-app/ios/App/App/Info.plist` (display name only)
- Modify: `backend/src/main.ts` (Swagger title `ALFRED API`), `backend/package.json` (description only)
- Modify (docs, headings and prose, not identifiers): `README.md`, `DEMO.md`, `pos-app/README.md`, `/Docker/Kamel/ClaudeApp/CLAUDE.md` (first heading), `/Docker/Kamel/ClaudeApp/MEMORY.md` (first heading)
- Do not touch: the two generated native copies listed in Global Constraints, `backend/prisma/schema.prisma`, `docs/superpowers/**`, `docker/**`, the strings in `frontend/src/pages/ChatAssistant.tsx`, `frontend/src/lib/i18n.tsx` and `backend/src/modules/chat-agent/**` (Task 2 owns them).

**Interfaces:**
- Consumes: nothing.
- Produces: product name `ALFRED` in all visible titles; Task 2 uses the same spelling in chat copy.

- [ ] **Step 1: Write the check first.** Create the one-line check as a script step, not a file: run `grep -rIn "Business Hub" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist --exclude-dir=.superpowers --exclude=ALFRED.pdf /Docker/Kamel/ClaudeApp | grep -v "docs/superpowers/\|/ios/App/App/public\|/android/app/src/main/assets\|chat-agent\|ChatAssistant.tsx\|i18n.tsx\|m19-chat-agent"`. Expected before the change: lines listed above (FAIL = non-empty output).
- [ ] **Step 2:** Make the replacements in the files listed. Each is display text only; keep `appId`, `package`, keys and names untouched.
- [ ] **Step 3:** Re-run the Step 1 command. Expected: empty output. Also run `grep -rn "ALFRED" frontend/index.html pos-app/index.html pos-app/src/pages/Login.tsx` to see the new names.
- [ ] **Step 4:** Run `cd frontend && npm run build`, `cd ../pos-app && npm run build` and `cd ../backend && npm run typecheck`. Expected: all succeed.
- [ ] **Step 5: Commit** `feat(brand): rename product to ALFRED in titles, app names and docs`.

### Task 2: Alfred's voice in chat and the Settings tab

**Files:**
- Modify: `backend/src/modules/chat-agent/chat-agent.service.ts` (`REPLIES`), `backend/src/modules/chat-agent/llm-chat.adapter.ts` (`SYSTEM` prompt and the capability list text if it names the product), `backend/test/m19-chat-agent.e2e-spec.ts` and any `*.spec.ts` under `backend/src/modules/chat-agent/` that assert reply text
- Modify: `frontend/src/pages/Settings.tsx` (`TABS` label and the matching `tab ===` check), `frontend/src/pages/ChatAssistant.tsx` (guide strings that say "Business Hub"), `frontend/src/lib/i18n.tsx` (Arabic entries for every changed string)
- Modify: `docs/INTEGRATIONS.md` (the "Settings → Chat assistant" mentions become "Settings → Ask Alfred")

**Interfaces:**
- Consumes: product spelling from Task 1.
- Produces: `REPLIES` keys unchanged (`unlinked`, `linked`, `linkFailed`, `rateLimited`, `error`, each `{ en, ar }`), new English copy below; tab label `Ask Alfred`.

New English copy (exact):
- `unlinked`: "This number isn't linked yet. In ALFRED, open Settings → Ask Alfred to connect it."
- `linked`: "Linked. I'm Alfred. Ask me about sales, top items, stock or hours."
- `linkFailed`: "That code didn't work. Create a new one in ALFRED and try again."
- `rateLimited`: "You've reached the hourly limit for questions. Please try again a little later."
- `error`: "Sorry, I couldn't get that report just now. Please try again shortly."
- Claude persona sentence, prepended to the `SYSTEM` prompt: "You are Alfred, a dependable right hand to the restaurant owner: calm, concise, discreet and clear. Explain rather than overwhelm. The owner leads; you make them more capable. No emojis."
- Guide strings in `ChatAssistant.tsx`: replace "the Business Hub number" with "the ALFRED number" and "your own data in Business Hub" with "your own data in ALFRED"; the five steps and "Good to know" items otherwise keep their meaning.
- Arabic: write each `ar` entry in the same calm voice (Alfred as "ألفرد" in running Arabic text, "ALFRED" for the product name where the English keeps it); keep existing Arabic where the English meaning did not change.

- [ ] **Step 1: Write the failing tests.** Update the exact-string constants in `m19-chat-agent.e2e-spec.ts` (`UNLINKED`, `LINK_FAILED`, the linked/error/rate-limited expectations) and any chat-agent unit spec to the new English copy; add a unit assertion in the chat-agent service spec that every `REPLIES` key has non-empty `en` and `ar` and that none of them contains "Business Hub" or an exclamation mark; add a spec in `llm-chat.adapter.spec.ts` asserting the request body's `system` contains "You are Alfred" and still contains "never invent numbers" and "quote them verbatim".
- [ ] **Step 2:** Run `npx jest src/modules/chat-agent` and `npx jest --config ./test/jest-e2e.json --forceExit test/m19-chat-agent`. Expected: FAIL on the changed strings.
- [ ] **Step 3: Implement** the copy changes in the service and adapter, the Settings tab rename (`TABS` entry, every `tab ===` comparison, and the `ar` dict key), the guide string edits, and the INTEGRATIONS wording. Arabic strings per the rule above.
- [ ] **Step 4:** Re-run the Step 2 commands, then `npm test`, `npm run typecheck`, and `cd ../frontend && npm run build`. Expected: all pass. Then run the full e2e suite once (`npx jest --config ./test/jest-e2e.json --forceExit`). Expected: only the 2 known failures.
- [ ] **Step 5:** Run `grep -rn "Business Hub" backend/src frontend/src` . Expected: empty.
- [ ] **Step 6: Commit** `feat(chat): Alfred's voice in chat replies and an "Ask Alfred" settings tab`.

---

## Self-review
- Spec coverage: rename visible name (T1), keep identifiers (Global Constraints + T1 grep), tone of replies and Claude persona (T2), Settings tab "Ask Alfred" and guide wording (T2), tests updated (T2), native apps need rebuild (noted), no logo/colors (Global Constraints). Redeploy and push are not part of the plan; they need the user's go-ahead.
- Names consistent: `REPLIES` keys and the tab label `Ask Alfred` are the same in both tasks.
- Proportion: plan is shorter than the spec-by-conversation; no code bodies.
