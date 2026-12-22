# UI Changes — 2026-12-22

All screenshots were captured against an isolated local server (temp `DATA_DIR`, free port, offline DB, mock Brevo, real `/signin`).

| # | What the user sees | Screen | How to get there (clicks) | Screenshots |
| --- | --- | --- | --- | --- |
| 1 | Active Box 61 (`1812-0627559-007`) with stale Shift #13 `SOLD_OUT` record no longer dead-ends with `"Pack #0627559 was already sold out... No duplicate sale saved."`; proceeds normally (here opening the existing large-jump confirmation since 7 of 10 tickets jumped from `000` to `007`). | Dashboard (`End Shift` scan) | Open POS with Box 61 active + stale Shift #13 `SOLD_OUT` record → click `End Shift` → scan `1812-0627559-007` | `01-soldout-active-box61-before.png`, `01-soldout-active-box61-after.png` |
| 2 | Non-ticket / unrecognized scan `9007-099013-137 (162)` in a GA store no longer opens `#setBoxModal` / `"New Lottery Ticket"` with guessed `$1 / 300 tickets`; displays `"This is not the ticket barcode. Scan the barcode at the bottom of the ticket."` with voice (note: clipped in the existing fixed-width status card). | Dashboard (`End Shift` / `In Progress` scan) | Open GA POS → scan `9007-099013-137 (162)` | `02-bad-9007-scan-before.png`, `02-bad-9007-scan-after.png` |
| 3 | Already-sold-out pack (`0112233`, not active in any box) opens the existing `Update Ticket` recovery modal (`"This Ticket was sold out in previous shift — Do you want to add this Ticket back into New Shift?"` with `No` / `Yes`) instead of a dead-end `"already sold out"` error card. | Dashboard (`End Shift` scan → `#updateSoldOutTicketModal`) | Open POS with pack `0112233` sold out in history → click `End Shift` → scan `1650-0112233-005` | `03-soldout-recovery-before.png`, `03-soldout-recovery-after.png` |
