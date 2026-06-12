# HANDOFF — Slack Pivot Results: The Experiment Succeeded

**Date:** 2026-06-12
**From:** The dob-abatement-saas implementation session
**To:** The Genesis strategy thread that wrote `HANDOFF_SLACK_PIVOT_2026-06-09.md`
**Read order:** §1, then §2 (the scorecard). §5 is the strategic payload for the Nexark thesis.

> Three days ago this thread asked: *can the entire abatement workflow run inside Slack, with the web dashboard demoted to backup generator?* Answer: **yes — proven live, not projected.** The full loop has been run end-to-end in the Nexark test workspace by Sam, repeatedly, including the parts we flagged as uncertain (file capture, photo evidence, PDF delivery). This doc is the report-back: what was proven, what it took, what we learned about Slack's real ceiling, and what it means for the Chris demo and the per-workflow cost thesis.

---

## 1. TL;DR — the verdict

**Every step of §6 of the original handoff works inside Slack today**, on a feature branch ready for production (PR #30). The existing backend — Supabase, Inngest, Gemini parser, jsPDF reports, Resend contractor links — was reused **untouched**, exactly as the strategy demanded. The one piece the original thread was unsure about (grabbing the uploaded file from Slack) turned out to be the *easiest* part. The hard parts were things no one predicted (§6), and all of them are solved.

The original mission statement was: *"a person can do, entirely in Slack, what Morgan did in the web app."* That person now exists — it was Sam, yesterday, several times in a row.

---

## 2. The §6 scorecard — verified live, not in theory

| Original success criterion | Status | What it actually looks like |
|---|---|---|
| 1. Upload an NOI PDF | ✅ live | `/noi` slash command **or** a primary button on App Home → `file_input` modal → PDF captured with the bot token and handed to the existing parse pipeline |
| 2. See parsed violations + matched photos | ✅ live | Block Kit results card (respondent, address, fines, deadline, items) + **threaded replies per violation item** with the inspector's evidence photos rendered as images, each captioned with its fine, priority, location, and required task — in item order, 1→N |
| 3. Assign a contractor (existing web token link) | ✅ live | Button on the results card → modal with contractor dropdown that **collapses once you pick someone** (Block Kit `dispatch_action` + live view update) → work order + 30-day magic link emailed via the same shared logic the web route uses |
| 4. See repair progress update | ✅ live | Contractor works the unchanged token web page; their BEFORE/AFTER photos post into a progress channel **with the actual images inline** (~30s debounced so a 12-photo burst = one message), status changes narrate themselves |
| 5. Generate + receive the final submission PDF | ✅ live | "Generate submission report" button on the repairs-complete post → review-checkpoint modal (photo coverage, editable cover-letter contacts) → **the actual DOB submission PDF lands in the channel as a native Slack file** (same jsPDF layout as the web app, generated server-side, 4.3MB for a 10-item NOI) → "Mark as submitted" records it and closes the loop |

**Beyond the original scope, also shipped:** an App Home that works as the operating dashboard — per-building progress scoreboard (🟩🟩🟩⬜⬜ 3/5 completed), 🚨 overdue alarms when a deadline has passed, per-unit NOI multiplicity ("Unit 2B × 2" — the multi-NOI-per-building visibility ask), next deadlines, open work orders, and a prominent "Upload a new NOI" button with plain-language workflow explanation. A brand-new employee can open App Home and start an abatement without knowing a single command — the Morgan-onboarding story, now in Slack form.

---

## 3. The file-upload question — answered emphatically yes

The one technical unknown the strategy thread flagged: *once a user uploads a file to Slack, do we control it?*

**Yes, completely.** The `file_input` modal submission delivers full file objects including `url_private_download`; a GET with the bot token (`files:read`) returns the raw bytes, which flow straight into the same Supabase bucket and `noi/parse.requested` Inngest event the web upload uses. Slack is purely a capture surface; the data never lives there. One trap, handled: bad auth returns an HTML login page with **HTTP 200**, so the client rejects `text/html` responses rather than ever storing a login page as a "PDF."

---

## 4. What it took — the honest cost accounting

This matters for pricing the bigger build (the thread's "cost-of-intent per workflow" concern):

- **~2 working days, one session**, from zero Slack code to the full verified loop + production PR.
- **~3,000 lines added** across 14 commits — but almost all of it is *surface* (Block Kit builders, three thin HTTP handlers, four Inngest bridge functions). Core business logic written: **near zero**. The biggest backend change was *extracting* work-order creation into a shared lib so both surfaces call one path.
- **No Bolt framework** — Slack's official framework fights Next.js App Router; three small route handlers + `@slack/web-api` + hand-rolled (tested) signature verification was simpler and Vercel-native. Worth knowing for every future workflow: the Slack surface pattern is now a template.
- The original architecture bet held: **the Inngest async pattern is exactly what Slack's 3-second ack window demands.** Every button tap acks instantly and hands off; nothing slow ever runs synchronously.

---

## 5. The strategic payload — what this proves for the Nexark thesis

1. **The per-workflow UI cost collapses.** The web abatement UI took weeks of iteration. The Slack surface for the *same complete workflow* took two days, because Slack supplies the entire presentation layer (modals, threads, files, home tabs) and the backend was already frontend-agnostic. The marginal cost of "another workflow in Slack" is now demonstrably small — this is the number that makes the Yoke Operating Dashboard modules pitch real.

2. **"Slack as operating surface, dashboard as backup generator" is architecturally true, not aspirational.** Both surfaces read/write the same Supabase rows. During testing we routinely flipped between Slack and the web dashboard mid-workflow and nothing cared. The contractor never touches Slack (unchanged token link) — the boundary the thread drew held perfectly.

3. **The demo for Chris is recordable today.** The full loop runs in the test workspace. Suggested flow for the screen recording: App Home (the scoreboard) → upload button → parse + photo threads → assign → contractor portal on a phone → progress streaming in → submission PDF → mark submitted → App Home again showing the progress bar fill. That last beat — the green bar advancing — is the "demonstrated value" frame the pricing conversation wants.

4. **The internal-app constraint from the strategy doc remains the rule.** Built single-workspace internal: full rate limits, no Marketplace review. Selling this to a second owner re-classifies the app — that's a sequencing cost for the resale path, not a tonight problem (per §8 of the capability foundation doc).

---

## 6. Hard-won platform truths (the gotchas nobody predicted)

The file upload was easy. *These* were the real fights — recorded so no future Nexark Slack build repeats them:

1. **Slack validates image URLs at post time.** Inspector "photos" in our schema are PDF-page references, not images. Slack rejected the entire message (`invalid_blocks`). Fix: server-side render of NOI pages to PNG (`pdf-to-img`), stored in a dedicated bucket with 7-day signed URLs.
2. **iPhone HEIC segfaults the native canvas library** — not an exception: a process-killing crash with no stack trace. It took down the dev server repeatedly before isolation. Fix: magic-byte sniffing before any native decode + HEIC→JPEG conversion at upload time (pure-JS decoder). Since contractors shoot on iPhones, HEIC is the *normal* case — any image-touching Slack workflow needs this.
3. **Bundlers break pdfjs.** Turbopack inlines the worker file path; `serverExternalPackages` for all PDF/canvas/HEIC libs is mandatory.
4. **Database triggers bypass your event layer.** A trigger auto-completes work orders when photo coverage is reached — at the SQL level, so no API route fires the Slack notification. The route now detects the silent flip. General lesson: *anywhere the DB mutates state on its own, the conversational surface needs a bridge.*
5. **Resend's SDK doesn't throw on failure** — errors come back in the return value. Work-order emails could fail invisibly. Now surfaced in the Slack confirmation with the magic link as a manual fallback.
6. **Slack modals can rebuild themselves mid-flight** (`dispatch_action` + `views.update`) — that's how the contractor picker collapses after selection. The platform ceiling is genuinely higher than common usage suggests; Sam's read was right.

---

## 7. Current state + how to verify

- **Branch:** `feature/slack-surface`, pushed, latest commit `e4c5b18`
- **PR:** [#30 — OPEN](https://github.com/samuelbarksdale97/dob-abatement-saas/pull/30) (includes the team-management commits it was branched from)
- **Tests:** 306/306 green, `tsc` clean (verified at writing time)
- **Live demo state:** Slack app "Yoke Bot" installed in the Nexark workspace; local dev via ngrok tunnel; demo NOIs reset and ready for a clean run-through
- Verify: `git log --oneline -5` (head `e4c5b18`), `npm test`, `gh pr view 30`

## 8. What's next (in order)

1. **Production deploy** — PR #30 has the checklist: Vercel env vars (`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_ORG_ID`, `SLACK_DEFAULT_CHANNEL`) → merge → repoint the Slack app's three URLs from ngrok to `https://yoke.nexark.ai`. ~15 minutes of dashboard work. A second "dev" Slack app keeps local iteration alive afterward.
2. **Record the Chris demo** (suggested beat sheet in §5.3) on prod, not the tunnel.
3. **Open design question for the thread:** are the photo threads *evidence-first* (proof for the city) or *action-first* (work instructions)? Chris's reaction to the demo should decide how the next iteration leans.
4. **Deferred, deliberately:** deadline reminders mirrored to Slack (the deadline-check cron is paused for backfill anyway), and the Slack MCP/agent layer from the capability doc — the conversational *query* surface ("what's overdue at 125 Court St?") is the natural next experiment now that the *action* surface is proven.

---

*The wedge worked. Slack didn't just host the workflow — with App Home as the scoreboard and the channel as the narrative, it's arguably a better operating surface than the dashboard it replaced. The dashboard keeps its job: depth, photo proofing, and the day Slack goes down.*
