# Old reports whose numbers change after Batch A

Checked on 30 Dec 2026 (store date) on all 38 store files we have (198 saved numbers: Reports list and totals,
Day Reports, Day Report shift lines, Shift Report "View" boxes). Live data was NOT checked.

| Store | Report | Box / book | Before | After |
| --- | --- | --- | --- | --- |
| Amigo (GA) | Dec 14, 2026 - Shift #7, Shift Report "View" (closed 7:00 am) | Box 1, book 0019424 | 43 sold, $129, "Corrected" | 0 sold, $0 |
| Amigo (GA) | Dec 14, 2026 - Shift #8, Shift Report "View" (closed 7:19 am) | Box 1, book 0019424 | 43 sold, $129, "Corrected" | 0 sold, $0 |
| Amigo (GA) | Dec 14, 2026 - Shift #9, Shift Report "View" (closed 7:20 am) | Box 1, book 0019424 | 43 sold, $129, "Corrected" | 0 sold, $0 |

Why: the correction (43 sold) was made for shift #10 only. The other 3 shifts borrowed it by mistake.
Shift #10 still shows 43 sold, $129. The Dec 14 Day Report and all Reports totals do not change.
Nothing in the saved data was changed: only what the screen shows.

To check live data later: put a copy of the live pos_state files in C:\Projects\lotto-work\live-export and run
`node oldrep.mjs <old code> old.txt`, `node oldrep.mjs <new code> new.txt`, then compare the two files.
