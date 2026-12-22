# LottoTrack Pro — Release Notes (22 Dec 2026)

Prepared for the senior developer from a read-only check comparing live/pushed commit `origin/lottotrack-site-polar-email` (`c94c9db`) against `C:\Projects\lotto` (`43638fc` + uncommitted working changes).

> **Important:** Do **not** run any data repair script or modify saved past reports. Per the owner's decision, **old reports are NOT corrected**, and running `scripts/repair-stale-soldout.mjs` is **not** required.

---

## 1. What Changed for Users (By Item #)

1. **Sold-out recovery restored (#1):** Scanning a previously `SOLD_OUT` pack (that is not currently active in a box) opens `#updateSoldOutTicketModal` (`"Do you want to add this Ticket back into New Shift?"`) instead of dead-ending on an error banner.
2. **Active box wins over old `SOLD_OUT` records (#2):** Packs currently `ACTIVE` in a dispenser box always scan and close normally even if stale `SOLD_OUT` history rows exist. The conflict is logged as `STALE_SOLDOUT_CONFLICT` for the nightly integrity check without deleting history.
3. **Non-ticket barcodes blocked safely (#3):** Barcodes such as `9007-099013-137 (162)` or retail UPCs in GA/SC stores never open `"New Lottery Ticket"` or invent a `$1 / 300` game; they show `"Wrong barcode. Scan the barcode at the bottom of the ticket."` + voice and save nothing.
4. **Cross-state `"WRONG STATE"` rejection restored (#4):** Scanning an SC ticket in a GA store (or GA ticket in an SC store) shows the restored `"Invalid Ticket: <State> game #... is not valid for a <StoreState> store."` banner with alert tone instead of treating it like a non-lottery barcode.
5. **Rules 20b–20e locked (#5):** GA `#1812` Festive Frenzy (`$30`, `10` tickets/pack), `25` null `SC_PENDING_PACK_SIZES`, manual sold-out check in `handleSetBoxForTicket`, and the in-shift `"BOX #N IS SOLD OUT"` banner remain unchanged.
6. **Owner rules, message snapshot, and tests locked (#6 — DONE):** `AGENTS.md`, `docs/OWNER_RULES.md` (Rules 1–25), `docs/APPROVED_MESSAGES.md` (`373` locked entries + Tour + Voice/Card), `tests/test-behavior-snapshot.test.mjs`, and `tests/test-owner-rules-lock.test.mjs` enforce every rule across GA and SC.
7. **Shift Integrity Check popup cleanup (#7):** Active boxes with stale `SOLD_OUT` history do not trigger the popup on `Get Report`; real integrity issues render a clean 1-line header + max 10 box lines + `"and N more"`; manual `#fixPosErrorBanner` displays a single `⚠️` icon.
8. **No PIN on the 5 destructive actions (#8):** Cashiers, managers, and owners can run all 5 `authorizeDestructiveAction()` actions (remove box book as Discontinued/Damaged, remove In-Stock book, archive partial pack, reset shift/day sales to `$0`, delete/archive book in Inventory) with a required written reason, Undo, soft archive (`ARCHIVED`), pre-change backup, and audit log. Clear Box PIN (`#btnSetCountZero`) stays unchanged.
9. **`$699` pricing kept + landing test updated (#9):** Keeps the `$699` lifetime license pricing from commit `1023d3d` (already on `origin/lottotrack-site-polar-email`); `tests/test-new-store-creation-ga-sc.test.mjs` now checks `/` (`src/site/Landing.jsx`) + `/signup` instead of deleted `/landing/index.html`.
10. **Per-email `"Auto-send"` switches (#10):** In `Settings > Email reports to`, each email gets an `Auto-send` toggle next to `Remove` (default ON for existing and new addresses). Automatic Shift and Day report emails send only to Auto-send ON emails, while `OWNER_REPORT_COPY_EMAIL` always gets a copy (hidden from store responses/UI). Manual resend still works for any listed email.
11. **One-time Guided Tour for new store owners (#11):** 7 chapters, 24 steps (19 spotlights + 5 centered explanation cards), shown once only to a newly created licensed store owner (`store_users.tour_seen = 0`). Existing users default to `tour_seen = 1`; cashiers, managers, admins, and test stores never see it. Instant `TOUR_ENABLED=false` kill switch.
12. **Voice guidance + `LAST SCAN` card + bright non-covering overlay (#12 / Rule 24):** Normal scans are silent; End Shift adds `"Next, box N."`, `"1 box left: box N."` / `"N boxes left..."`, `"All boxes scanned."`, Get Report adds the 4th unscanned-box phrase, and shift re-scans speak `"This ticket is already scanned."` once. Errors never linger across subsequent good scans. When a modal opens, `LAST SCAN` stays crisp above the backdrop via `#lastScanModalOverlay`, and overlapping dialogs shift horizontally left if space permits (same width/height/buttons).
13. **Wrong-ticket scan behavior replaces Rule 20a (#13 — DONE):**
    - Scanning an out-of-range, before-start, exceeds-remaining ticket or merged/truncated scanner misread during `End Shift` or an active shift does **not** open `#fixTicketPositionModal` or any popup. It turns `LAST SCAN` yellow (`"Wrong ticket number"` + box/range reason), speaks `"Check the ticket for box <N>."`, and saves nothing. Manual Box Details editing (`#btnFixPosition` / Edit details) stays intact.
    - Removed the temporary `(SSS)` bracket mismatch check from `detectActiveBoxScannerMisread` (`src/main.js`) while keeping range, before-start, more-than-left, and merged/truncated burst checks intact.
    - Updated Tour Step 15 (`src/tour.js`, `ch5-scan-boxes`, and `docs/APPROVED_MESSAGES.md`) to: `"After tapping End Shift, scan the top ticket in each box. Boxes turn green when done. If a ticket number is wrong, the message box tells you which box to check. Scan it again."`
14. **Cashier = Owner on Shift Integrity Check (#14):** `#largeJumpConfirmModal` shows `"Reason (required)"` and `"Override & Continue"` identically for Cashiers, Managers, and Owners; removes `"Please call the owner or manager to approve."`; blocks blank reasons (`400 REASON_REQUIRED`); logs overrides (`actor`, `role`, `timestamp`, `box`, `pack`, `reason`) and emails them in the nightly integrity alert to `OWNER_REPORT_COPY_EMAIL`.
15. **Maximum volume voice & louder safe SFX (#15 / Rule 25):** Every `SpeechSynthesisUtterance` plays at `utt.volume = 1.0`, and `SoundFX` cues play at `0.65`–`0.95` gain routed through a Web Audio `DynamicsCompressorNode` peak limiter.

### Left Unchanged (4 Items Waiting for Owner Decision Tomorrow)
- **Correct-report role restriction:** Past-day & Shift Report `Correct` button and server corrections remain Owner/Manager-only (`403 UNAUTHORIZED_ROLE` for cashiers).
- **Email status label difference:** `'Email not set up'` vs `'Email queued'` display when Brevo is unconfigured remains Owner/Manager vs Cashier as before.
- **Manual send / retry email role restriction:** `POST /api/reports/send-email` remains Owner/Manager-only.
- **Sold-out-today stale-history edge case:** If an active pack with stale `SOLD_OUT` history is marked `SOLD_OUT` during today's shift before `Get Report` (making its slot `EMPTY`), Shift Integrity Check still flags it.

### Release Verification Gate
- Pre-release build (`npm run build`) and full chained verification (`run_29_x3.mjs --rounds=1`, covering `golden-barcode`, `ga-sc-separation`, `owner-rules-lock`, `behavior-snapshot`, `guided-tour`, `voice-lastscan-modal-visibility`, `integrity-popup-fix`, `report-email`, and all remaining suites) are required to pass 100% before commit and push.

---

## 2. Exact Branch & Commit State to Deploy

- **Branch:** `lottotrack-site-polar-email`
- **Currently live / pushed (`origin/lottotrack-site-polar-email`):** `c94c9db9086a113516d4dbab6ddf5478663308f6` (2026-12-21)
- **Current local `HEAD`:** `43638fc5d148846ccc4b6a314537029436913cae` (1 commit ahead of `origin`)
- **Required Git Step First:** **ALL uncommitted changes** in `C:\Projects\lotto` (`AGENTS.md`, `app/index.html`, `docs/*`, `server.js`, `src/audio.js`, `src/data.js`, `src/main.js`, `src/tour.js`, `src/tour.css`, `src/style.css`, `src/dashboard-modern.css`, `src/server/integrityCheck.js`, `scripts/migrations/2026-12-22-guided-tour.sql`, `.agents/rules/owner-change-rules.md`, and `tests/*`) **must be reviewed, tested, and committed to `lottotrack-site-polar-email` before pushing and deploying**. Never commit or push `server_data/` (keep `server_data/` clean and untouched).

---

## 3. Database Migrations (Run on Staging First, In Order)

Run Section 1 **PRE-CHECKS** inside each file before running Section 2 DDL, and always run against **Staging first**, then **Production** after backup:

1. `scripts/migrations/2026-12-21-inventory-safety.sql`
   - *Live status:* **Already committed in live `c94c9db`** — check Section 1 pre-checks first; it may already have been applied on production (`ON DELETE RESTRICT` on 5 report/inventory FKs, `store_inventory` unique key `(store_id, pack_number)`, `active_dispensers.store_id`, `store_pending_tickets.status` ENUM).
2. `scripts/migrations/2026-12-21-report-email-outbox.sql`
   - *Live status:* **Already committed in live `c94c9db`** — `CREATE TABLE IF NOT EXISTS report_email_outbox`; verify table & indexes (`uk_outbox_dedupe`, `idx_outbox_due`).
3. `scripts/migrations/2026-12-21-integrity-issues.sql`
   - *Live status:* **Already committed in live `c94c9db`** — `CREATE TABLE IF NOT EXISTS integrity_issues`.
   - *Live status:* **Updated in this release commit (`c94c9db` had only 4 ENUM values).** Safe to run once whether `integrity_issues` is new or already created: expands `issue_type` ENUM with `OPEN_LOWER_THAN_LAST_CLOSE`, `STALE_SOLDOUT_CONFLICT`, and `INTEGRITY_OVERRIDE` if absent (`information_schema.COLUMNS` pre-check).
4. `scripts/migrations/2026-12-22-guided-tour.sql`
   - *Live status:* **NEW in this release (not on live `c94c9db`).**
   - Adds `store_users.tour_seen TINYINT(1) NOT NULL DEFAULT 1` (safe for existing users: `DEFAULT 1` means existing owners never see the tour; new store owners inserted on signup/license/approval get `tour_seen = 0`). `server.js:986` also runs idempotent `ensureColumn()` on startup.

---

## 4. Required Environment Variables & Brevo DNS Check

Set/verify these on **Staging** and **Production**:

- `MAIL_PROVIDER=brevo`
- `BREVO_API_KEY=<valid Brevo transactional v3 API key>`
- `MAIL_FROM_EMAIL=<verified sender address matching your authenticated domain>`
- `MAIL_FROM_NAME=LottoTrack Pro`
- `OWNER_REPORT_COPY_EMAIL=<owner copy email receiving all Shift & Day report copies + nightly integrity alerts; never shown to stores>`
- `TOUR_ENABLED=true` *(or set `TOUR_ENABLED=false` to disable the guided tour everywhere with zero code changes)*

**Brevo domain verification:** Confirm the sending domain has valid **SPF** and **DKIM** records verified (green/authenticated) in the Brevo dashboard before deploy so report & integrity emails send cleanly without `400` errors or spam filtering.

---

## 5. Deploy & Rollback Checklist

1. **Backup production first:** Take a full MySQL backup (`mysqldump` + binlog/snapshot) and tag/record current live commit (`c94c9db`) and `DATA_DIR` backup before touching production.
2. **Staging verification with real data copies:**
   - Apply pending migrations (check `1`–`3`, run `4`) on staging MySQL.
   - Load copies of real **Amigo (GA)** and **Anish (SC)** store data into isolated staging `DATA_DIR` / staging DB (never test directly on live data).
   - Build (`npm run build`), start staging, and test via real `/signin`: scan active box with stale `SOLD_OUT` history, wrong-ticket scan (`LAST SCAN` + voice, no popup), Cashier & Owner `Shift Integrity Check` with written reason, Cashier 5 destructive actions, Settings `Auto-send` toggle, End Shift + Get Report + Brevo email delivery, and `TOUR_ENABLED=true` on a fresh test owner vs existing Amigo/Anish owner.
3. **Owner sign-off & morning deploy:** Deploy **only after owner `"approved"`**, during low morning traffic (before first shift opens or between quiet hours).
4. **Watch the first shift:** Monitor server logs, `/api/health`, first End Shift / Get Report sync (`200`), `report_email_outbox` (`SENT` rows in DB/logs), `integrity_issues` / nightly check output, and zero `409`/`500` client errors.
5. **No repair script needed:** Confirm **no** correction/backfill was run on historical reports (`scripts/repair-stale-soldout.mjs` stays unused on production).
6. **How to roll back if needed:**
   - Stop app service, check out previous live commit `c94c9db` (`git checkout c94c9db` or redeploy previous Railway build artifact), run `npm run build` / restart app server, and restore `server_data/` / MySQL backup if data rollback is requested.
   - To roll back the tour DB column cleanly: roll back `server.js` **first** (otherwise `ensureColumn()` recreates `tour_seen` on startup), then optionally run Section 4 rollback in `scripts/migrations/2026-12-22-guided-tour.sql` (`ALTER TABLE store_users DROP COLUMN tour_seen`). Leave `2026-12-21-report-email-outbox.sql` and `2026-12-21-inventory-safety.sql` tables intact so live report/outbox rows are preserved.
