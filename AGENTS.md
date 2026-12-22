# LottoTrack Pro: OWNER'S CHANGE RULES (never break these)

The system is used by real stores every day. A working system must never break.

1. DO ONLY WHAT THE OWNER ASKS. Never add new logic, rules, checks, blocks, screens,
   popups, messages, buttons, settings or features that the owner's prompt does not ask
   for by name. If you think something new is needed, STOP and ask the owner first.
2. NEVER REMOVE OR REPLACE EXISTING LOGIC. Never delete, disable, rename or replace an
   existing flow, rule, popup, message or behavior unless the owner's prompt names it exactly.
3. EXISTING BEHAVIOR IS PROTECTED. Before any change, list every existing behavior the change
   could touch. If anything would work or look different for a cashier, manager or owner,
   STOP and ask the owner before doing it.
4. NEVER BLOCK A CASHIER. Never add anything that stops a scan, sale, End Shift or report.
   If something looks wrong: show it, let the user fix it, and log it. Blocking needs the
   owner's written approval.
5. OWNER RULES ARE LOCKED. docs/OWNER_RULES.md and tests/test-owner-rules-lock must always
   pass. Never edit the rules or those tests to make a change pass.
6. BUG FIX = SMALLEST CHANGE. Fix only the reported bug. Do not "improve" or clean up
   anything nearby.
7. TEST ON REAL DATA. Every change must also be tested on copies of real store data (GA and
   SC, e.g. Amigo and Anish copies), not only fake test data. If no copy is available, say so.
8. BEHAVIOR SNAPSHOT. tests/test-behavior-snapshot must pass: every user-visible popup, block,
   toast and voice message is listed in docs/APPROVED_MESSAGES.md. A new, removed or changed
   one fails the test unless the owner approved it in the prompt.
9. EVERY REPORT MUST SAY: "What behaves differently for users:" followed by a list with
   screenshots, or "Nothing."
10. GIT AND DEPLOY: never commit, push, merge or deploy unless the owner asks in that prompt.
    Nothing goes live without the owner's "approved" and a staging test with real store data.
11. WHEN UNSURE, ASK. Do not guess.
