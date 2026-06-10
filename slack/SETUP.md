# Slack Surface — Setup & First Live Test

Step 1 of the Slack pivot (HANDOFF_SLACK_PIVOT_2026-06-09.md §11.4): the
`/noi` upload → parse → results-in-channel slice. The code is built and
unit-tested; this doc covers the manual one-time setup (creating the Slack
app) and the first live run.

## How the file grab works (the question that gated this)

Yes — once a user uploads a file through the `file_input` modal, **we have
full control of the bytes**:

1. User runs `/noi` → modal with a `file_input` element (PDF, max 1, 100MB cap).
2. On submit, the `view_submission` payload contains full Slack file objects —
   including `url_private_download`.
3. Our app (holding `files:read`, which the `file_input` element requires)
   GETs that URL with `Authorization: Bearer <bot token>` and receives the raw
   PDF bytes.
4. We store the bytes in the same `noi-pdfs` Supabase bucket the web upload
   uses and fire the same `noi/parse.requested` Inngest event. From there the
   existing pipeline runs untouched.

Known trap (handled in `src/lib/slack/client.ts`): if auth is wrong, Slack
returns an HTML login page with HTTP 200 instead of an error — we reject
`text/html` responses so a login page never gets stored as a "PDF".

## One-time setup (Sam, ~10 minutes)

1. **Create the app:** https://api.slack.com/apps → *Create New App* → *From a
   manifest* → pick the test workspace → switch the dialog to **JSON** and
   paste `slack/manifest.json` with `<BASE_URL>` replaced (see "Local dev"
   below for the tunnel URL).
2. **Install to workspace** (Settings → Install App). Approve the scopes.
3. **Collect credentials** into `.env.local` (and Vercel env for prod):

   ```bash
   SLACK_BOT_TOKEN=xoxb-...        # OAuth & Permissions → Bot User OAuth Token
   SLACK_SIGNING_SECRET=...        # Basic Information → App Credentials
   SLACK_ORG_ID=ecaaac47-5f73-4d13-b00a-6f706ce37bdc   # Yoke org (single-workspace app → fixed org)
   ```

4. **Invite the bot** to the test channel: `/invite @yoke-abatement`.

## Local dev (Slack needs public URLs)

```bash
# Terminal 1 — Next.js
NEXT_PUBLIC_APP_URL=http://localhost:3006 PORT=3006 npm run dev

# Terminal 2 — Inngest (must match the port)
npx inngest-cli@latest dev -u http://localhost:3006/api/inngest

# Terminal 3 — tunnel (either)
ngrok http 3006
# or: cloudflared tunnel --url http://localhost:3006
```

Put the tunnel URL into the Slack app config (slash command URL +
interactivity URL — *App settings → Slash Commands / Interactivity*), or
re-paste the manifest with `<BASE_URL>` = the tunnel URL.

## The live test

1. In the test channel: `/noi` → modal opens.
2. Attach a sample NOI from `docs/sample-nois/` → *Parse it*.
3. Expect within seconds: ":page_facing_up: Parsing *<file>*…" posted to the
   channel.
4. Expect within ~1–2 min: the parsed-results card (notice #, respondent,
   address, fines, deadline, violation items, photo count, dashboard link).
5. Verify in the web dashboard that the violation appears identically — both
   surfaces read the same Supabase rows.

## What's built where

| Piece | File |
|---|---|
| Signature verification (v0 HMAC, replay window) | `src/lib/slack/verify.ts` |
| File extraction from view_submission | `src/lib/slack/payload.ts` |
| Bot client + authenticated file download | `src/lib/slack/client.ts` |
| Modal + result Block Kit builders | `src/lib/slack/blocks.ts` |
| `/noi` slash command (opens modal, <3s ack) | `src/app/api/slack/commands/route.ts` |
| Modal submission → Inngest enqueue | `src/app/api/slack/interactions/route.ts` |
| URL-verification handshake | `src/app/api/slack/events/route.ts` |
| Download → store → trigger parse → poll → post results | `src/inngest/functions/slack-ingest-noi.ts` |
| App manifest | `slack/manifest.json` |

Design notes:
- **No Bolt.** The handoff suggested Bolt-on-Next, but Bolt expects to own the
  HTTP server; in App Router we only need three small handlers, so we use
  `@slack/web-api` + hand-rolled (tested) signature verification. Less
  framework friction on Vercel, same capabilities.
- **`parse-noi.ts` is untouched.** The Slack ingest function polls
  `violations.parse_status` (15s interval, 10 min cap) instead of modifying
  the pipeline to emit a completion event. If polling ever feels wasteful,
  swap to a `noi/parse.completed` event + `step.waitForEvent`.
- **Org mapping is an env var** (`SLACK_ORG_ID`) because this is a
  single-workspace internal app. Multi-workspace would need a
  `slack_teams → orgs` table — and triggers Marketplace review (HANDOFF §8).

## Next slices (per HANDOFF §7 table)

1. Assign contractor: button on the results card → modal with
   `external_select` of contractors → existing `/api/work-orders` logic.
2. Contractor progress: post back into the channel when the token portal
   receives photos.
3. Submission report: generate via existing jsPDF lib, deliver into Slack via
   `files.getUploadURLExternal` → `files.completeUploadExternal`
   (`files:write` is already in the manifest).
