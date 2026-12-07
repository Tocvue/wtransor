# WTransor Android content.js Fixture Results

- Ran at: 2026-11-21T16:28:37.210Z
- Node: v26.8.1
- Passed: 10/10

| Case | Description | Status | Detail |
|---|---|---|---|
| A1 | Android WebMessageListener bridge + duplicate injection guard + slab viewport meta | PASS | viewport="width=device-width, initial-scale=1, maximum-scale=1, interactive-widget=resizes-content", settingsCalls=1 |
| A2 | New WA flex parent direction (wide nearly-centered bubbles) via Android bridge | PASS | flex-start -> incoming, flex-end -> outgoing |
| A3 | Old .message-in/.message-out wins over flex parent | PASS | explicit markers override flex parent |
| A4 | Unknown alignment skipped from scan, context, and customer language | PASS | unknown direction never treated as Customer |
| A5 | Quoted message excluded and cannot set customer language | PASS | quoted text excluded |
| A6 | 12 loaded history messages + scroll-up prepend older messages (no 8-cap) | PASS | initial=12 newest-first, after prepend=15 total |
| A7 | Conversation-switch async isolation (stale in-flight scan discarded) | PASS | stale Alice response blocked; Bob translated |
| A8 | Draft language uses incoming only + confirm replace leaves translation only (including beforeinput fallback) | PASS | incoming-only ES detected, Chromium beforeinput replace committed "La garantía es de un año.", sent=0 |
| A9 | Opening chat scrolls to latest message and keyboard shrink clamps #main above keyboard | PASS | scrollTop=2400, maxMainHeight=410px, noWindowScrollFight=true |
| A10 | Chromium paste replacement succeeds even when Selection normalizes anchorNode to parent element | PASS | paste committed cleanly with normalized selection: "Hermano, ¿cuándo se va a realizar el pago exactamente?" |
