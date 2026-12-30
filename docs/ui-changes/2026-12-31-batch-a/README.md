# Batch A: report numbers and report emails (before / after)

- `01-correction-next-shift-*`: shift A sold 3, corrected to 6. Shift B really sold 1. Before: shift B showed 6. After: 1.
- `02-correction-day-report-*`: the same day in the Day Report. Before: 6 tickets. After: 7 (6 corrected + 1).
- `03-day-email-*`: the Day Report email of the same day. Before: only the last shift. After: the whole day, as on screen.

- `04-put-back-dr-*`: a book marked Sold Out by mistake in a closed shift, put back and sold again (6 really sold). Before: a full book more. After: 6.

No screen, text or button changed. Only wrong numbers changed. Rules 40 to 46 in `docs/OWNER_RULES.md`.
