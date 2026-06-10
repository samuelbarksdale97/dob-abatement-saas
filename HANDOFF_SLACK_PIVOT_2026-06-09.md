# HANDOFF — The Slack Pivot: Abatement as Nexark's First Slack-Native Workflow

**Date:** 2026-06-09
**From:** Genesis strategy session (Sam + Claude)
**To:** The dob-abatement-saas implementation session (this repo)
**Read order:** §1 first, then §6 (the mission) and §7 (the technical path). Everything else is the WHY.

> This doc introduces a **new strategic direction**, not a continuation of the web-app roadmap. You've been building the DOB abatement platform as a Next.js web app. We now want to prove that the *entire* abatement workflow can run **inside Slack** — with the web app you already built becoming the fallback surface, not the primary one. Tonight's experiment is a one-to-one port. This explains why, and exactly how to start.

---

## 1. TL;DR — the mission

**Prove that the abatement platform you already built can be driven end-to-end from inside Slack**, reusing the existing Supabase backend, Inngest pipeline, Gemini OCR, jsPDF report generator, and Resend contractor links untouched. If we can demonstrate a one-to-one Slack version of the current workflow, that becomes the proof we show Chris (Yoke Management) — *the working thing, not a pitch* — and the basis for pricing a much larger build.

This is not "add a Slack notification." It's "Slack becomes the operating surface; the web dashboard becomes the backup generator."

---

## 2. The Nexark vision (the WHY behind everything below)

Nexark's thesis: **the era of "jobs" is becoming an era of "workflows."** Small operators like Chris don't need more SaaS; they need their *actual* operating process turned into durable, custom workflows that survive staff turnover and don't require learning enterprise software.

The abatement platform already proved this thesis, by accident, in production:
- Chris's previous abatement person (Nakeda) left for another company.
- The new person (Morgan) onboarded in **a few hours** and submitted a real abatement to the city the **same day** — no rebuild, no retraining cost.
- That is the exact thing Chris said is his single hardest problem: *"if they leave, is there a good off-boarding process so the next person can pick it up?"* We answered it without trying.

The bigger frame Sam pitched Chris (5 Jun consultation) and Andy (30 Mar): **a unified "Yoke Operating Dashboard" where abatement is Module 1**, and each future workflow (compliance calendar, asset-management readouts, acquisitions underwriting, insurance forms, eviction tracking) becomes another module on the same backbone. Andy's reaction: *"I love that."* Abatement is the wedge; the platform is the play.

**The concern that triggered the Slack idea:** abatement — *one* workflow — took real time and iteration to get right. If every Yoke function becomes its own bespoke workflow at that cost, the full build is slow and expensive. Slack might collapse that cost: if we can put a Slack front end on *any* workflow we build, we stop hand-crafting a web UI for each one.

---

## 3. The Slack strategy (the new direction)

**Slack becomes the operating surface, conversational layer, and system of action. The web dashboard becomes the backup.**

Why Slack, specifically:
- Sam **worked at Slack and personally built the Block Kit `file_input` element** — the exact primitive that lets a user upload a PDF/photo straight into a modal. So "can Slack do this?" isn't a guess; he knows the platform's true ceiling, which almost no one builds to.
- Slack is where a small team already talks all day. Putting the work where the conversation already happens raises visibility and invites more to be built on top.

**The architecture that makes the dashboard a true fallback, not redundant work:**

```
                 ┌─────────────────────────────────────┐
                 │   SUPABASE = system of record        │
                 │   (violations, photos, work orders,  │
                 │    submissions, contacts, orgs)      │
                 └───────────────┬─────────────────────┘
                                 │  both surfaces read/write the SAME data
              ┌──────────────────┴──────────────────┐
              ▼                                      ▼
   SLACK (primary surface)                 WEB DASHBOARD (backup generator)
   - upload NOI via file_input modal       - everything the web app already does
   - parse results posted as Block Kit      - runs the process by hand if Slack
   - assign contractor, approve report        is ever down
   - progress + deadlines posted to channel - "depth" view when someone wants it
   - report PDF delivered into Slack
              │
              ▼
   EXTERNAL CONTRACTOR (unchanged)
   - still gets the token web link (/contractor/[token]) — they're not in the workspace
   - their uploads flow back into Slack as progress updates
```

Sam's framing, verbatim: *"Slack becomes that immediate interface, the conversational layer and the system of record and action visible across the team. Our custom dashboard can still exist and still do the manual process. It's the backup generator for when the power goes off."*

The resilience argument is real, not hand-waving: because **Supabase is the system of record**, neither surface is a single point of failure. If Slack has an outage, Slack has elite incident teams on it *and* Chris logs into the dashboard and keeps moving. The data never lived in Slack.

---

## 4. Decisions locked in this session (with WHY)

1. **Slack is the primary interface; the web app becomes the fallback.** WHY: collapses the per-workflow UI cost; meets the team where they already work; raises visibility.
2. **Keep the web dashboard fully alive as a backup.** WHY: don't make Chris's whole operation depend on one tool being up; Supabase-as-record makes this nearly free.
3. **Prove before pitch.** WHY: Sam wants to *show* Chris a working Slack version, not propose an idea. A working one-to-one demo is the leverage to put a real dollar figure on the build (Chris will price off demonstrated value).
4. **External contractor flow stays exactly as it is** (token web link). WHY: contractors aren't in the Slack workspace; forcing them in is unrealistic. Slack receives their progress, doesn't capture it.
5. **Reuse the existing backend untouched.** WHY: the OCR/parse/report/email logic is already frontend-agnostic. The Slack work is a new *surface*, not a new system.

---

## 5. Current state of the web app (kanban)

| Workstream | Status | Artifacts |
|---|---|---|
| NOI upload + parse pipeline | ✅ DONE | `/api/parse`, Inngest `src/inngest/functions/parse-noi.ts`, Gemini via `src/lib/ai` |
| Violation tracking + dashboard | ✅ DONE | `src/app/(authenticated)/dashboard`, `/api/violations` |
| Contractor assignment + token portal | ✅ DONE | `/api/work-orders`, `/api/contractors`, `src/app/contractor/[token]` |
| Submission report (PDF) generation | ✅ DONE | `/api/submissions`, `src/lib/pdf`, jsPDF |
| Notifications | ✅ DONE | `/api/notifications`, Inngest `send-notification-email.ts` |
| CSV import (the NOI backlog import Chris asked for) | ✅ EXISTS | `/api/import`, `src/app/(authenticated)/import` |
| Team management (add/deactivate members, invites) | 🔄 IN FLIGHT | branch `feature/team-management-productionization`; latest commit `0bc731b` "fix(team): close last-owner gap + gate OWNER-only controls" |
| **Slack surface** | ⬜ NOT STARTED | this handoff |

- **Repo:** https://github.com/samuelbarksdale97/dob-abatement-saas · **Vercel:** project `dob-abatement-saas` (auto-deploys on push to `main`)
- **Uncommitted on branch:** `package.json`, `src/app/api/inngest/route.ts`, `supabase/.temp/cli-latest`, untracked `docs/nexark-dob-presentation.html`. Decide whether to stash/commit before starting Slack work.
- Full prior context: [PROJECT_STATUS.md](PROJECT_STATUS.md), [docs/technical-specification.md](docs/technical-specification.md).

---

## 6. The experiment (the concrete mission for tonight)

**Goal:** a one-to-one Slack version of the abatement loop, reusing the existing backend. Success = a person can do, *entirely in Slack*, what Morgan did in the web app:

1. Upload an NOI PDF.
2. See the parsed violations + matched photos come back.
3. Assign a contractor (who still gets the existing web token link).
4. See repair progress update.
5. Generate + receive the final submission PDF.

If that loop works end-to-end in Slack, the experiment succeeded.

---

## 7. Technical path (how to actually build it)

**Core principle: add a Slack *surface*, call the *existing* routes/lib. Write almost no new business logic.**

**Stack choice:** Slack **Bolt for JavaScript/TypeScript**, mounted as Next.js API routes in *this* app (e.g. `src/app/api/slack/events/route.ts`, `.../interactions/route.ts`, `.../commands/route.ts`). One deploy, on the Vercel project you already have. Reuse `src/lib/*` and trigger Inngest exactly like the web routes do.

**Step → Slack primitive → existing code to reuse:**

| Abatement step | Slack mechanism | Reuse |
|---|---|---|
| Upload NOI | `file_input` element inside a modal (or drop PDF in channel → `file_shared` event, fetch `url_private` with `files:read`) | hand bytes to the same parse entrypoint behind `/api/parse` → Inngest `parse-noi` |
| Parse / OCR / photo-match | none (backend) — **ack the Slack interaction in <3s, let Inngest do the slow work**, then post results | `src/inngest/functions/parse-noi.ts`, `src/lib/ai`, Supabase |
| View parsed violations | Block Kit message / App Home; violation photos as image blocks from Supabase signed URLs | `/api/violations`, Supabase storage |
| Assign contractor | button → modal → `static_select`/`external_select` of contractors; "add new" via text inputs | `/api/work-orders`, `/api/contractors` — **contractor still gets the existing `/contractor/[token]` link** |
| Contractor uploads repair photos | **unchanged** — external token web page | `src/app/contractor/[token]`; on submit, post a progress update back into Slack |
| Generate submission report | backend jsPDF; deliver the PDF into Slack via `files.getUploadURLExternal` → `files.completeUploadExternal` | `/api/submissions`, `src/lib/pdf` |
| Human review checkpoint | modal preview (data + thumbnails) with Approve/Edit before generate (modals stack up to 3 views) | existing submission-review logic |
| Deadlines / notifications | mirror to a Slack channel instead of (or alongside) email | Inngest `deadline-check.ts`, `send-notification-email.ts` |

**Why this is fast:** the Inngest async pattern you already use is *exactly* what Slack's 3-second ack window requires. You never run OCR on a button press in either world — you ack, enqueue, post when done. The hard part (parse + match + report) is built and frontend-agnostic.

**App config:** version-controlled Slack **app manifest**; bot token + scopes `chat:write`, `chat:write.customize`, `files:read`, `im:write`, `commands`; opening a modal needs no scope (uses the `trigger_id` from an interaction). HTTP mode (not Socket Mode) for production.

---

## 8. Known traps & gotchas (read before coding)

- **3-second ack window.** A button tap gives you 3s to return HTTP 200, and the `trigger_id` for opening a modal expires in 3s and is single-use. Never run slow work synchronously on a tap — ack, then process via Inngest, then `chat.update` / post. (You already do this; just honor it.)
- **`file_input` is GA** (since Jan 2024) and supports `filetypes` + `max_files`. NOI PDFs and repair photos can be uploaded straight into a modal. (Sam built this element.)
- **External contractors can't be Slack users.** They're third-party 1099s, not in the workspace. Slack Connect would mean onboarding a maintenance crew onto Slack per job — don't. Keep the token web page; Slack only *receives* their progress.
- **Block Kit visual limits.** 100 blocks/modal, 50/message, one image per image block, 3000 chars/section. Rich before/after photo *grids* are clunky in Slack — paginate, or keep deep visual proofing on the web dashboard. This is a reason the dashboard stays.
- **Productization re-classifies the app (strategic, not tonight).** A single-workspace **internal** app keeps full API rate limits + can use Slack's MCP server. The moment we install the same app in a *second* org (Andy's "sell abatement to other owners" idea), it becomes "distributed" → Slack Marketplace approval (weeks–months) + the 2025 rate-limit clampdown. Build Chris's as internal-only; budget Marketplace approval into any resale path. A standalone web product has none of that friction — another reason to keep the dashboard.
- **Full verified Slack capability reference** (June 2026, fact-checked): `/Users/unique_vzn/dev/Genesis/clients/the-gathering-spot/2026-06-03_slack_capability_foundation.md` — covers Bolt-on-Vercel/Modal patterns, the cost-of-intent loop, Block Kit limits, rate-limit exemptions, MCP. Read §3, §5, §8.

---

## 9. Why we can streamline this fast (the ability story)

- The **backend is already frontend-agnostic.** Every abatement step has a working API route + Inngest function. Slack is a new caller of the same endpoints.
- **The contractor link already exists** as a token page — the one piece that *can't* be Slack is already built the right way.
- **The async pipeline already matches Slack's constraints.** Inngest = the offload Slack's 3s ack demands.
- **Sam built `file_input`** — we are building to Slack's real ceiling, not the common shallow usage.
- **The proof is already banked:** Morgan onboarded in hours; abatement survived turnover. We're not proving the workflow works — we're proving the *surface* can move.

---

## 10. How to verify state on resume + restart commands

```bash
cd /Users/unique_vzn/dev/dob-project/dob-abatement-saas
git status -sb                     # confirm branch + uncommitted set noted in §5
git log --oneline -5               # latest should be 0bc731b (team mgmt)
npm install                        # if fresh
npm run dev                        # Next.js app (Turbopack) on :3000
npm run dev:inngest                # Inngest dev server (needed for parse pipeline)
npm test                           # vitest — confirm green before adding a surface
```

- Env: `.env.local` (encrypted copy `.env.local.gpg`). Slack work needs new vars: `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` (+ app manifest).
- Sample NOIs to test the loop: `docs/sample-nois/` and the PDFs in the `dob-project/` parent dir.

---

## 11. Concrete next steps (start here)

1. **Decide the branch.** Either finish/commit `feature/team-management-productionization` or branch `feature/slack-surface` off it cleanly. Note the uncommitted files in §5 first.
2. **Create the Slack app** (manifest-based), grab bot token + signing secret into `.env.local`. Internal/single-workspace.
3. **Stand up the Slack event + interaction endpoints** as Next API routes: `src/app/api/slack/events/route.ts`, `src/app/api/slack/interactions/route.ts`. Verify Slack's URL verification handshake + 3s ack.
4. **Build step 1 of the loop first: upload → parse.** A slash command or `file_input` modal that hands the PDF to the same entrypoint as `/api/parse`, enqueues Inngest `parse-noi`, and posts the parsed violations back as a Block Kit message. That single slice proves the pattern; the rest is repetition.
5. **Then assign-contractor → progress → generate-report**, each reusing its existing route per the §7 table.
6. **Demo target:** the full §6 loop runnable in a test Slack workspace, so Sam can screen-record it for Chris.

**Do NOT** rebuild any parse/report/email logic. If you're writing OCR or PDF code, stop — it exists in `src/lib` and `src/inngest`.
