# Kinglet — WhatsApp daily check-in bot for elderly parents

A working prototype: registers a parent's number + one family contact number,
sends daily WhatsApp check-ins (food, medication, hydration, walk, vitals,
wellbeing, evening family call), escalates to the family contact if a
check-in goes unanswered, and auto-sends a weekly + monthly summary to the
family contact.

**Zero npm installs required** — everything uses Node's built-in modules
only (`http`, `https`, `fs`). Just needs Node.js 16+ installed.

**Runs in MOCK_MODE by default** — no real WhatsApp messages are sent until
you plug in real Meta API credentials. Every "send" is printed to the
console instead, so you can see and test the whole flow safely for free.

---

## 1. Try it right now (2 minutes, no setup)

```bash
node test_scenario.js
```

This simulates one full day for a demo family — check-in sent, parent
replies "Done", a second check-in never gets a reply, the scheduler
escalates to the family contact after the silence window, and a weekly
report is generated. Nothing real is sent; it's a safe, self-contained demo.

## 2. Register your first real family (still in MOCK_MODE — totally safe)

```bash
node onboarding.js \
  --parentName "Meena Sharma" --parentPhone "+919000000001" \
  --familyName "Rohit Sharma" --familyPhone "+919000000002" --familyRelation "son" \
  --language hindi
```

This saves the two numbers — **#1 the parent** (receives check-ins) and
**#2 the family contact**, i.e. the kid/spouse/grandkid who gets escalation
alerts and the weekly/monthly report — into `data/parents.json`.

You can register more than one family by running `onboarding.js` again with
different details.

## 3. Start the bot

```bash
node index.js
```

This starts:
- the **webhook server** (listens for replies from the parent's number)
- the **scheduler loop** (checks the clock every minute — see `LOOP_INTERVAL_MS`
  — and sends check-ins / escalations / reports exactly on schedule)

In MOCK_MODE, watch your terminal: every message the bot "sends" is printed
there instead of actually going out over WhatsApp.

---

## Going live — what you actually need to check first

You mentioned you already have a WhatsApp Business account but need to
check on API developer access. Here's exactly what that means:

1. Go to **developers.facebook.com** and create a Meta developer account
   (free) if you don't have one.
2. Create an **App** → add the **WhatsApp** product to it.
3. Meta will give you a **test phone number** for free, plus a temporary
   access token, under the app's "WhatsApp > API Setup" page. This is
   enough to send real messages to up to 5 phone numbers (great for a
   pilot with your first few test families) without any business
   verification step.
4. Copy `.env.example` to `.env` and fill in:
   - `WHATSAPP_TOKEN` — the access token from that page
   - `PHONE_NUMBER_ID` — also on that page
   - Set `MOCK_MODE=false`
5. To receive replies (button taps), Meta needs a **public URL** to send
   webhook events to — this sandbox/your laptop won't work for that, since
   Meta needs to reach it from the internet. Deploy `index.js` to a free
   host like **Render.com** or **Railway.app** (both have generous free
   tiers, no credit card needed for Render's free web service tier), then
   in the Meta App dashboard's "WhatsApp > Configuration" screen, set your
   webhook URL to `https://your-app.onrender.com/webhook` and the verify
   token to whatever you set in `.env` (`VERIFY_TOKEN`).
6. Once that's connected, test with your own phone number first before
   adding any real family.

To go beyond 5 test recipients, Meta requires **WhatsApp Business
verification** of your number — this is the one step that takes real
calendar time (Meta review, sometimes a few days) and is outside anyone's
direct control.

## Deploying to a real host (Render.com — free tier)

A `render.yaml` file is already included, so Render can read your settings
automatically:

1. Push this `kinglet-bot` folder to a **GitHub repo** (private is fine —
   Render can deploy from a private repo once you connect your GitHub
   account). The included `.gitignore` already keeps your real `.env` and
   `data/parents.json` out of the repo.
2. Go to **dashboard.render.com → New → Blueprint**, connect the repo. Render
   reads `render.yaml` and sets up the web service, build command
   (there's nothing to build — zero npm dependencies), and start command
   (`node index.js`) automatically.
3. Render will prompt you to fill in the secret env vars marked
   `sync: false` in `render.yaml` (`WHATSAPP_TOKEN`, `PHONE_NUMBER_ID`,
   `VERIFY_TOKEN`, and the Google TTS/STT keys if you're using voice) —
   paste in the real values from your Meta/Google dashboards.
4. Once deployed, your webhook URL is `https://<your-service-name>.onrender.com/webhook`
   — enter that in Meta's "WhatsApp > Configuration" screen along with your
   `VERIFY_TOKEN`.
5. `https://<your-service-name>.onrender.com/health` always returns a plain
   `200 OK` (no Meta params needed) — that's what Render's own health check
   pings, and it's also a quick way to confirm the service is actually up
   from your own browser.

No `render.yaml`? Railway.app works too — same idea (connect the GitHub
repo, set the same env vars, start command `node index.js`), just without
the one-click blueprint file.

**Read this before trusting either host with real families — it's a real
gap, not a formality:** both Render's and Railway's *free* tiers use an
**ephemeral filesystem**. Every redeploy, restart, or free-tier
spin-down-then-wake-up **wipes `data/parents.json` completely** — every
registered parent, family contact, and check-in history, gone, with no
warning. This JSON-file datastore (`lib/db.js`) was built for a pilot of a
handful of families tested by hand, not for surviving host restarts.
Before you rely on this for real families, do one of:
- Upgrade to a paid plan with a **persistent disk** (Render: Starter plan +
  a mounted disk; mount it at `/opt/render/project/src/data` and nothing
  else needs to change), or
- Migrate `lib/db.js` off the JSON file to a real database (even a free
  tier of something like Postgres or a hosted Redis/SQLite-over-network
  option) — a bigger change, but the right one before scaling past a
  handful of test families.

## Message templates — required for this to actually work as a daily bot

This is separate from business verification, and it doesn't go away once
you're verified — it's a permanent WhatsApp rule: a normal message (buttons
or plain text) can only be sent to a number that has messaged **you**
within the last 24 hours. A daily check-in bot is the opposite of that —
it messages the parent first, every day, whether or not they replied
yesterday. Once a parent (or the family contact) goes quiet for a day,
which will happen regularly, the next check-in/alert/report needs to go
out as a pre-approved **message template** instead, or Meta rejects it
outright.

This is already wired into the code (`lib/scheduler.js` checks each
number's last-inbound timestamp and picks a normal send or a template
send automatically — see `isSessionOpen` and `test_session_window.js`).
What's still on you: creating and getting the actual templates approved
in **Meta Business Manager → WhatsApp Manager → Message Templates**
before going live. You need three:

1. **`kinglet_checkin_hi`** (category: Utility, language: Hindi) — body:
   `{{1}}` (this is where the check-in question gets inserted, e.g.
   "Namaste! Kya aapne khana kha liya?"), with two quick-reply buttons:
   "✅ Done" and "Not yet". **Set each button's payload to exactly
   `GENERIC_DONE` and `GENERIC_NOTYET`** — the code matches replies to
   these exact strings.
2. **`kinglet_checkin_en`** — same as above, English, language: English.
3. **`kinglet_alert_en`** (category: Utility, English) — body: `{{1}}`,
   no buttons needed. Used for escalation alerts and weekly/monthly
   reports to the family contact when their session is closed.

Template names must match `.env`'s `WHATSAPP_TEMPLATE_CHECKIN_HINDI` /
`WHATSAPP_TEMPLATE_CHECKIN_ENGLISH` / `WHATSAPP_TEMPLATE_ALERT` exactly
(the three names above are the defaults, so no `.env` change needed if
you use them as-is). Template review by Meta is usually fast once your
business is verified (often under a day), but can bounce back once for
edits on the first submission — budget a couple of days, not zero.

## Payments (UPI AutoPay) — partially automatic now

This bot has no payment logic of its own — that lives entirely on the
separate homepage (Razorpay account + subscription link). But the
registration half of the gap is now closed: when a family pays on the
homepage and taps "Send details on WhatsApp", this bot recognizes that
exact message format and **automatically registers the parent** — no more
manually running `onboarding.js` for every new family. See `lib/webhook.js`
(`parseSetupRequest`) and `test_auto_registration.js`.

**Honest limitation:** this does not verify that payment actually happened
— it trusts that anyone sending this exact message format has already paid,
since the homepage's flow requires completing payment before that button is
reachable. A closed-loop fix (checking a real Razorpay webhook/payment
record before registering) needs a real backend + Razorpay Key Secret,
which the current static-homepage architecture doesn't have. Fine for a
small pilot run on trust; worth closing before scaling past that.

Razorpay and Cashfree both support UPI AutoPay subscriptions via their
APIs, but both require KYC approval (PAN, bank account, business/individual
proof) before you can collect real money — typically 3–7 business days.
Worth starting that KYC process in parallel with the WhatsApp Business
verification above, since neither blocks the other.

## Project structure

```
kinglet-bot/
├── index.js              # entry point — starts webhook + scheduler
├── onboarding.js          # CLI to register a parent + family contact (manual fallback)
├── test_scenario.js       # safe end-to-end demo, no live credentials needed
├── test_auto_registration.js  # tests the WhatsApp-message auto-registration pipeline
├── .env.example           # copy to .env once you have real Meta credentials
├── .gitignore              # keeps .env and real family data out of git
├── render.yaml               # Render Blueprint — see "Deploying to a real host"
├── package.json
├── data/
│   ├── .gitkeep            # keeps this folder in git even though parents.json is ignored
│   └── parents.json       # your family data — plain JSON, easy to inspect (gitignored)
└── lib/
    ├── config.js          # reads .env, sets sane defaults
    ├── db.js               # tiny JSON-file datastore
    ├── whatsapp.js         # sends + downloads media (mock or real Graph API)
    ├── tts.js               # generates voice-note audio (Google Cloud TTS)
    ├── stt.js                # transcribes incoming voice replies (Google Cloud STT)
    ├── scheduler.js            # the looping method — checks the clock every minute
    ├── webhook.js               # receives replies from Meta (button/text/voice)
    └── reports.js                # builds the weekly/monthly summary text
```

## Customizing check-in times

Pass any of these flags to `onboarding.js` to override the defaults:
`--food_morning`, `--medication_morning`, `--water`, `--walk`, `--vitals`,
`--wellbeing`, `--evening_family_call` — each takes a 24-hour `HH:MM` value.

## Try the tests

```bash
node test_scenario.js              # 2-number setup, check-in, escalation, weekly report
node test_freetext_and_report.js   # on-demand "report" command + free-text reply matching
node test_voicenote.js             # sending voice notes + graceful fallback to text-only
node test_incoming_voice.js        # receiving voice-note replies + transcription matching
node test_session_window.js        # 24h session-window fallback to message templates
node test_auto_registration.js     # auto-registering a new parent from the homepage's WhatsApp message
```

All run against a throwaway data file and in MOCK_MODE — safe to run
anytime, including after you make changes, to catch regressions early.

## Voice notes (new)

Check-ins now send a spoken voice note first (via Google Cloud
Text-to-Speech), followed by the text+button prompt right after — WhatsApp
doesn't support quick-reply buttons attached directly to audio messages, so
both go out together. Get a free-tier API key at console.cloud.google.com
(enable the "Text-to-Speech API"), set `GOOGLE_TTS_API_KEY` in `.env`, and
it's live. Leave it blank and check-ins simply stay text+buttons only — the
bot never breaks because of a missing or failed TTS call.

**Receiving** voice-note replies is now handled too: if a parent replies by
speaking instead of tapping a button or typing, the bot downloads the
audio, transcribes it via Google Cloud Speech-to-Text, and runs the
transcript through the exact same done/not-yet matching logic as a typed
reply. Set `GOOGLE_STT_API_KEY` in `.env` to enable it. Without a key
(or in MOCK_MODE), voice replies are logged as "unrecognized_voice" for
manual review — **this is a real fix, not a pre-existing feature**: an
earlier version of this bot silently dropped every voice-note reply with
no trace at all, caught while answering a direct question about whether
voice notes actually work end-to-end. See `test_incoming_voice.js`.

**Important honest caveat:** the actual network calls to Google's TTS/STT
APIs and to Meta's Graph API (for the voice note send, media upload, and
media download) have NOT been verified end-to-end from within the build
sandbox — that sandbox's outbound network is restricted to package
registries (npm/pypi/github) only. Three different TTS approaches were
tried during build (Microsoft Edge TTS, Google Translate TTS, offline Piper
models) and every one was blocked at the network level. The code follows
Google's and Meta's documented API contracts, and every fallback path
(TTS/STT failure never blocks a check-in or drops a reply) is fully
tested — but test the real network calls yourself the moment this is
deployed somewhere with normal internet access, before trusting it with a
real family.

## Known limitations (honest, on purpose)

- Free-text reply matching (a parent saying "haan kha liya" instead of
  tapping a button) is implemented with simple keyword matching — good
  enough for a pilot, but not real NLP. It only recognizes a fixed list of
  Hindi/English words and phrases; anything else is logged as
  "unrecognized_text" so it's visible in reports rather than silently lost.
  Test coverage caught and fixed one real false-positive bug during build
  (see `test_freetext_and_report.js`) — expect more edge cases to surface
  once real families start replying in their own words.
- Voice notes and the Graph API media upload are code-complete but
  untested against the real network — see the caveat above.
- Escalation alerts and weekly/monthly reports to the family contact are
  English-only today, regardless of the parent's `language` setting — a
  pre-existing gap, not something the session-window fix above changed.
- This is a single-process prototype (JSON file storage) — fine for a pilot
  of a handful of families, not yet built for hundreds of concurrent users.
