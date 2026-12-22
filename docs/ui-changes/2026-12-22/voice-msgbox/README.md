# Voice Guidance, LAST SCAN Card & Modal Visibility (GA & SC)

Captured on an isolated local server (`DATA_DIR` temp folder, free port, offline dummy DB, mock Brevo, real `/signin`).

## Point B: LAST SCAN Card & Voice (GA & SC)

| State | Case | Label | Card Title | Card Detail | Badge | Alert Amber | Spoken Voice(s) | Screenshots (Before / After) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GA | End Shift normal box scan | `LAST SCAN · 4:08 PM` | `Box 7 done` | `4 left · Next: box 20` | `1/5` | No | *(silent)* | `ga-b1-endshift-normal-before.png`, `ga-b1-endshift-normal-after.png` |
| GA | End Shift box already scanned (`Next, box N.`) | `LAST SCAN · 4:08 PM` | `Box 7 is already scanned` | `Nothing counted twice · Next: box 20` | `1/5` | Yes | "This box is already scanned." + "Next, box 20." | `ga-b2-endshift-already-before.png`, `ga-b2-endshift-already-after.png` |
| GA | End Shift last box with box 40 skipped | `LAST SCAN · 4:08 PM` | `1 box left: box 40` | `Box 65 done · Scan box 40 before the report` | `4/5` | Yes | "1 box left: box 40." | `ga-b3-endshift-last-skipped-before.png`, `ga-b3-endshift-last-skipped-after.png` |
| GA | Shift ticket already scanned | `LAST SCAN · 4:08 PM` | `This ticket is already scanned` | `Nothing counted twice` | `!` | Yes | "This ticket is already scanned." | `ga-b4-shift-ticket-already-before.png`, `ga-b4-shift-ticket-already-after.png` |
| GA | Bad scan followed by good scan recovery | `LAST SCAN · 4:08 PM` | `Shift is still active` | `Box #7 · End shift to count total sales` | `7` | No | *(silent)* | `ga-b5-bad-then-good-before.png`, `ga-b5-bad-then-good-after.png` |
| GA | Long message wrap inside 130px height | `LAST SCAN · 4:08 PM` | `NOT A TICKET BARCODE` | `Wrong barcode. Scan the barcode at the bottom of the ticket.` | `!` | Yes | "This is not the ticket barcode. Scan the barcode at the bottom of the ticket." | `ga-b6-long-text-wrap-before.png`, `ga-b6-long-text-wrap-after.png` |
| SC | End Shift normal box scan | `LAST SCAN · 4:09 PM` | `Box 7 done` | `4 left · Next: box 20` | `1/5` | No | *(silent)* | `sc-b1-endshift-normal-before.png`, `sc-b1-endshift-normal-after.png` |
| SC | End Shift box already scanned (`Next, box N.`) | `LAST SCAN · 4:09 PM` | `Box 7 is already scanned` | `Nothing counted twice · Next: box 20` | `1/5` | Yes | "This box is already scanned." + "Next, box 20." | `sc-b2-endshift-already-before.png`, `sc-b2-endshift-already-after.png` |
| SC | End Shift last box with box 40 skipped | `LAST SCAN · 4:09 PM` | `1 box left: box 40` | `Box 65 done · Scan box 40 before the report` | `4/5` | Yes | "1 box left: box 40." | `sc-b3-endshift-last-skipped-before.png`, `sc-b3-endshift-last-skipped-after.png` |
| SC | Shift ticket already scanned | `LAST SCAN · 4:09 PM` | `This ticket is already scanned` | `Nothing counted twice` | `!` | Yes | "This ticket is already scanned." | `sc-b4-shift-ticket-already-before.png`, `sc-b4-shift-ticket-already-after.png` |
| SC | Bad scan followed by good scan recovery | `LAST SCAN · 4:09 PM` | `Shift is still active` | `Box #7 · End shift to count total sales` | `7` | No | *(silent)* | `sc-b5-bad-then-good-before.png`, `sc-b5-bad-then-good-after.png` |
| SC | Long message wrap inside 130px height | `LAST SCAN · 4:09 PM` | `NOT A TICKET BARCODE` | `Wrong barcode. Scan the barcode at the bottom of the ticket.` | `!` | Yes | "This is not the ticket barcode. Scan the barcode at the bottom of the ticket." | `sc-b6-long-text-wrap-before.png`, `sc-b6-long-text-wrap-after.png` |

## Point C: Modal Visibility & Slide-Left Across 5 Viewports x 6 Windows

Note: `before-geom-*.json` measured rects mid entrance-pop animation (~60ms); `after-geom-*.json` reports settled CSS layout (`panel.offsetWidth`/`panel.offsetHeight`, e.g. `680x708`, `1040`, `1000`, `720`, `1320`, `680x481`). Every window keeps its exact CSS width/height/top and clickable buttons. `#lastScanModalOverlay` remains bright and sharp in the top-right slot when non-overlapping (`unchanged` or `slid left`), and hides on `no room, unchanged` so no dialog button is ever covered.

| State | Viewport | Window | Classification | Overlay Visible | Before Left/Top (Settled/Init WxH) | After Left/Top (W x H) | Screenshots |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GA | 1920x1080 | `activation` | `unchanged` | Yes | `630,204 (660x687)` | `620,186 (680x708)` | `c-ga-activation-1920x1080-before.png`, `c-ga-activation-1920x1080-after.png` |
| GA | 1920x1080 | `inventory` | `unchanged` | Yes | `456,103 (1009x890)` | `440,81 (1040x918)` | `c-ga-inventory-1920x1080-before.png`, `c-ga-inventory-1920x1080-after.png` |
| GA | 1920x1080 | `receivebook` | `unchanged` | Yes | `485,231 (951x653)` | `460,197 (1000x687)` | `c-ga-receivebook-1920x1080-before.png`, `c-ga-receivebook-1920x1080-after.png` |
| GA | 1920x1080 | `boxdetails` | `unchanged` | Yes | `611,230 (698x636)` | `600,212 (720x656)` | `c-ga-boxdetails-1920x1080-before.png`, `c-ga-boxdetails-1920x1080-after.png` |
| GA | 1920x1080 | `endshiftconfirm` | `slid left` | Yes | `320,268 (1280x559)` | `244,198 (1320x684)` | `c-ga-endshiftconfirm-1920x1080-before.png`, `c-ga-endshiftconfirm-1920x1080-after.png` |
| GA | 1920x1080 | `fixticket` | `unchanged` | Yes | `630,349 (660x397)` | `620,299 (680x481)` | `c-ga-fixticket-1920x1080-before.png`, `c-ga-fixticket-1920x1080-after.png` |
| GA | 1440x900 | `activation` | `unchanged` | Yes | `390,114 (660x687)` | `380,96 (680x708)` | `c-ga-activation-1440x900-before.png`, `c-ga-activation-1440x900-after.png` |
| GA | 1440x900 | `inventory` | `slid left` | Yes | `216,87 (1009x742)` | `44,68 (1040x765)` | `c-ga-inventory-1440x900-before.png`, `c-ga-inventory-1440x900-after.png` |
| GA | 1440x900 | `receivebook` | `slid left` | Yes | `245,141 (951x653)` | `84,107 (1000x687)` | `c-ga-receivebook-1440x900-before.png`, `c-ga-receivebook-1440x900-after.png` |
| GA | 1440x900 | `boxdetails` | `unchanged` | Yes | `371,140 (698x636)` | `360,122 (720x656)` | `c-ga-boxdetails-1440x900-before.png`, `c-ga-boxdetails-1440x900-after.png` |
| GA | 1440x900 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `80,178 (1280x559)` | `60,117 (1320x666)` | `c-ga-endshiftconfirm-1440x900-before.png`, `c-ga-endshiftconfirm-1440x900-after.png` |
| GA | 1440x900 | `fixticket` | `unchanged` | Yes | `390,259 (660x397)` | `380,209 (680x481)` | `c-ga-fixticket-1440x900-before.png`, `c-ga-fixticket-1440x900-after.png` |
| GA | 1366x768 | `activation` | `slid left` | Yes | `353,48 (660x687)` | `311,30 (680x708)` | `c-ga-activation-1366x768-before.png`, `c-ga-activation-1366x768-after.png` |
| GA | 1366x768 | `inventory` | `no room, unchanged` | No (window on top) | `179,75 (1009x633)` | `163,58 (1040x653)` | `c-ga-inventory-1366x768-before.png`, `c-ga-inventory-1366x768-after.png` |
| GA | 1366x768 | `receivebook` | `no room, unchanged` | No (window on top) | `208,75 (951x653)` | `183,41 (1000x687)` | `c-ga-receivebook-1366x768-before.png`, `c-ga-receivebook-1366x768-after.png` |
| GA | 1366x768 | `boxdetails` | `slid left` | Yes | `334,74 (698x636)` | `271,56 (720x656)` | `c-ga-boxdetails-1366x768-before.png`, `c-ga-boxdetails-1366x768-after.png` |
| GA | 1366x768 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `47,112 (1272x559)` | `27,77 (1311x613)` | `c-ga-endshiftconfirm-1366x768-before.png`, `c-ga-endshiftconfirm-1366x768-after.png` |
| GA | 1366x768 | `fixticket` | `slid left` | Yes | `353,193 (660x397)` | `311,143 (680x481)` | `c-ga-fixticket-1366x768-before.png`, `c-ga-fixticket-1366x768-after.png` |
| GA | 1280x720 | `activation` | `slid left` | Yes | `310,40 (660x656)` | `225,22 (680x677)` | `c-ga-activation-1280x720-before.png`, `c-ga-activation-1280x720-after.png` |
| GA | 1280x720 | `inventory` | `no room, unchanged` | No (window on top) | `136,71 (1009x594)` | `120,54 (1040x612)` | `c-ga-inventory-1280x720-before.png`, `c-ga-inventory-1280x720-after.png` |
| GA | 1280x720 | `receivebook` | `no room, unchanged` | No (window on top) | `165,58 (951x639)` | `140,24 (1000x672)` | `c-ga-receivebook-1280x720-before.png`, `c-ga-receivebook-1280x720-after.png` |
| GA | 1280x720 | `boxdetails` | `slid left` | Yes | `291,50 (698x636)` | `185,32 (720x656)` | `c-ga-boxdetails-1280x720-before.png`, `c-ga-boxdetails-1280x720-after.png` |
| GA | 1280x720 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `44,88 (1192x559)` | `26,54 (1229x612)` | `c-ga-endshiftconfirm-1280x720-before.png`, `c-ga-endshiftconfirm-1280x720-after.png` |
| GA | 1280x720 | `fixticket` | `slid left` | Yes | `310,169 (660x397)` | `225,119 (680x481)` | `c-ga-fixticket-1280x720-before.png`, `c-ga-fixticket-1280x720-after.png` |
| GA | 1024x768 | `activation` | `slid left` | Yes | `182,48 (660x687)` | `43,30 (680x708)` | `c-ga-activation-1024x768-before.png`, `c-ga-activation-1024x768-after.png` |
| GA | 1024x768 | `inventory` | `no room, unchanged` | No (window on top) | `35,75 (954x633)` | `20,58 (983x653)` | `c-ga-inventory-1024x768-before.png`, `c-ga-inventory-1024x768-after.png` |
| GA | 1024x768 | `receivebook` | `no room, unchanged` | No (window on top) | `41,75 (943x653)` | `16,41 (992x687)` | `c-ga-receivebook-1024x768-before.png`, `c-ga-receivebook-1024x768-after.png` |
| GA | 1024x768 | `boxdetails` | `no room, unchanged` | No (window on top) | `163,74 (698x636)` | `152,56 (720x656)` | `c-ga-boxdetails-1024x768-before.png`, `c-ga-boxdetails-1024x768-after.png` |
| GA | 1024x768 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `35,103 (954x577)` | `20,68 (983x632)` | `c-ga-endshiftconfirm-1024x768-before.png`, `c-ga-endshiftconfirm-1024x768-after.png` |
| GA | 1024x768 | `fixticket` | `slid left` | Yes | `182,193 (660x397)` | `43,143 (680x481)` | `c-ga-fixticket-1024x768-before.png`, `c-ga-fixticket-1024x768-after.png` |
| SC | 1920x1080 | `activation` | `unchanged` | Yes | `630,204 (660x687)` | `620,186 (680x708)` | `c-sc-activation-1920x1080-before.png`, `c-sc-activation-1920x1080-after.png` |
| SC | 1920x1080 | `inventory` | `unchanged` | Yes | `456,103 (1009x890)` | `440,81 (1040x918)` | `c-sc-inventory-1920x1080-before.png`, `c-sc-inventory-1920x1080-after.png` |
| SC | 1920x1080 | `receivebook` | `unchanged` | Yes | `485,231 (951x653)` | `460,197 (1000x687)` | `c-sc-receivebook-1920x1080-before.png`, `c-sc-receivebook-1920x1080-after.png` |
| SC | 1920x1080 | `boxdetails` | `unchanged` | Yes | `611,230 (698x636)` | `600,212 (720x656)` | `c-sc-boxdetails-1920x1080-before.png`, `c-sc-boxdetails-1920x1080-after.png` |
| SC | 1920x1080 | `endshiftconfirm` | `slid left` | Yes | `320,268 (1280x559)` | `244,198 (1320x684)` | `c-sc-endshiftconfirm-1920x1080-before.png`, `c-sc-endshiftconfirm-1920x1080-after.png` |
| SC | 1920x1080 | `fixticket` | `unchanged` | Yes | `630,349 (660x397)` | `620,299 (680x481)` | `c-sc-fixticket-1920x1080-before.png`, `c-sc-fixticket-1920x1080-after.png` |
| SC | 1440x900 | `activation` | `unchanged` | Yes | `390,114 (660x687)` | `380,96 (680x708)` | `c-sc-activation-1440x900-before.png`, `c-sc-activation-1440x900-after.png` |
| SC | 1440x900 | `inventory` | `slid left` | Yes | `216,87 (1009x742)` | `44,68 (1040x765)` | `c-sc-inventory-1440x900-before.png`, `c-sc-inventory-1440x900-after.png` |
| SC | 1440x900 | `receivebook` | `slid left` | Yes | `245,141 (951x653)` | `84,107 (1000x687)` | `c-sc-receivebook-1440x900-before.png`, `c-sc-receivebook-1440x900-after.png` |
| SC | 1440x900 | `boxdetails` | `unchanged` | Yes | `371,140 (698x636)` | `360,122 (720x656)` | `c-sc-boxdetails-1440x900-before.png`, `c-sc-boxdetails-1440x900-after.png` |
| SC | 1440x900 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `80,178 (1280x559)` | `60,117 (1320x666)` | `c-sc-endshiftconfirm-1440x900-before.png`, `c-sc-endshiftconfirm-1440x900-after.png` |
| SC | 1440x900 | `fixticket` | `unchanged` | Yes | `390,259 (660x397)` | `380,209 (680x481)` | `c-sc-fixticket-1440x900-before.png`, `c-sc-fixticket-1440x900-after.png` |
| SC | 1366x768 | `activation` | `slid left` | Yes | `353,48 (660x687)` | `311,30 (680x708)` | `c-sc-activation-1366x768-before.png`, `c-sc-activation-1366x768-after.png` |
| SC | 1366x768 | `inventory` | `no room, unchanged` | No (window on top) | `179,75 (1009x633)` | `163,58 (1040x653)` | `c-sc-inventory-1366x768-before.png`, `c-sc-inventory-1366x768-after.png` |
| SC | 1366x768 | `receivebook` | `no room, unchanged` | No (window on top) | `208,75 (951x653)` | `183,41 (1000x687)` | `c-sc-receivebook-1366x768-before.png`, `c-sc-receivebook-1366x768-after.png` |
| SC | 1366x768 | `boxdetails` | `slid left` | Yes | `334,74 (698x636)` | `271,56 (720x656)` | `c-sc-boxdetails-1366x768-before.png`, `c-sc-boxdetails-1366x768-after.png` |
| SC | 1366x768 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `47,112 (1272x559)` | `27,77 (1311x613)` | `c-sc-endshiftconfirm-1366x768-before.png`, `c-sc-endshiftconfirm-1366x768-after.png` |
| SC | 1366x768 | `fixticket` | `slid left` | Yes | `353,193 (660x397)` | `311,143 (680x481)` | `c-sc-fixticket-1366x768-before.png`, `c-sc-fixticket-1366x768-after.png` |
| SC | 1280x720 | `activation` | `slid left` | Yes | `310,40 (660x656)` | `225,22 (680x677)` | `c-sc-activation-1280x720-before.png`, `c-sc-activation-1280x720-after.png` |
| SC | 1280x720 | `inventory` | `no room, unchanged` | No (window on top) | `136,71 (1009x594)` | `120,54 (1040x612)` | `c-sc-inventory-1280x720-before.png`, `c-sc-inventory-1280x720-after.png` |
| SC | 1280x720 | `receivebook` | `no room, unchanged` | No (window on top) | `165,58 (951x639)` | `140,24 (1000x672)` | `c-sc-receivebook-1280x720-before.png`, `c-sc-receivebook-1280x720-after.png` |
| SC | 1280x720 | `boxdetails` | `slid left` | Yes | `291,50 (698x636)` | `185,32 (720x656)` | `c-sc-boxdetails-1280x720-before.png`, `c-sc-boxdetails-1280x720-after.png` |
| SC | 1280x720 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `44,88 (1192x559)` | `26,54 (1229x612)` | `c-sc-endshiftconfirm-1280x720-before.png`, `c-sc-endshiftconfirm-1280x720-after.png` |
| SC | 1280x720 | `fixticket` | `slid left` | Yes | `310,169 (660x397)` | `225,119 (680x481)` | `c-sc-fixticket-1280x720-before.png`, `c-sc-fixticket-1280x720-after.png` |
| SC | 1024x768 | `activation` | `slid left` | Yes | `182,48 (660x687)` | `43,30 (680x708)` | `c-sc-activation-1024x768-before.png`, `c-sc-activation-1024x768-after.png` |
| SC | 1024x768 | `inventory` | `no room, unchanged` | No (window on top) | `35,75 (954x633)` | `20,58 (983x653)` | `c-sc-inventory-1024x768-before.png`, `c-sc-inventory-1024x768-after.png` |
| SC | 1024x768 | `receivebook` | `no room, unchanged` | No (window on top) | `41,75 (943x653)` | `16,41 (992x687)` | `c-sc-receivebook-1024x768-before.png`, `c-sc-receivebook-1024x768-after.png` |
| SC | 1024x768 | `boxdetails` | `no room, unchanged` | No (window on top) | `163,74 (698x636)` | `152,56 (720x656)` | `c-sc-boxdetails-1024x768-before.png`, `c-sc-boxdetails-1024x768-after.png` |
| SC | 1024x768 | `endshiftconfirm` | `no room, unchanged` | No (window on top) | `35,103 (954x577)` | `20,68 (983x632)` | `c-sc-endshiftconfirm-1024x768-before.png`, `c-sc-endshiftconfirm-1024x768-after.png` |
| SC | 1024x768 | `fixticket` | `slid left` | Yes | `182,193 (660x397)` | `43,143 (680x481)` | `c-sc-fixticket-1024x768-before.png`, `c-sc-fixticket-1024x768-after.png` |
