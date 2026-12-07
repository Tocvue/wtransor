# WTransor iPhone content.js Fixture Results

- Ran at: 2026-12-02T08:31:12.677Z
- Node: v26.8.1
- Passed: 12/12

| Case | Description | Status | Detail |
|---|---|---|---|
| F1 | New WA structure without .message-in/.message-out: vertical flex align-items flex-start/flex-end, including wide nearly-centered bubbles | PASS | incoming=incoming, outgoing=outgoing, translateCalls=2 |
| F2 | Old .message-in / .message-out still wins over flex parent | PASS | explicit .message-in/.message-out overrode conflicting flex align-items |
| F3 | Narrow and wide conversation widths both classify direction properly | PASS | verified narrow (360px) and wide (1100px) widths |
| F4 | Unknown alignment (center or non-vertical-flex) is NOT classified incoming and NOT used for customer language or context | PASS | unknown align-items=center & flex-direction=row skipped from scan, context, and draft language |
| F5 | Quoted message excluded and does not set customer language | PASS | quoted-message excluded from both scan and customer language resolution |
| F6 | 9+ already-loaded history messages are scanned newest-first with no last-8 cutoff | PASS | translated all 12 messages newest-first (12 -> 1) |
| F7 | Scroll-up appending older messages at the top triggers scan of newly loaded older nodes | PASS | initial=6, after prepend older=4, total translated=10 |
| F8 | Conversation-switch async isolation: stale in-flight scan does not write to old or new chat | PASS | stale Alice request discarded; Bob message translated cleanly |
| F9 | Draft language resolution uses only true incoming messages (ignores outgoing foreign text) | PASS | detectLanguage called on incoming "Hola, cual es el precio?", draft translated to ES |
| F10 | Confirm replace leaves ONLY the translation in composer (no leftover Chinese draft, manual send only) | PASS | composer="The lead time is about two weeks.", sentCount=0 |
| F11 | Rapid A -> B -> A conversation switch discards stale A in-flight scan | PASS | discarded stale A response; applied=FRESH_TRANSLATION_A |
| F12 | Opening chat scrolls to latest message and keyboard shrink clamps #main above keyboard | PASS | scrollTop=2000, maxMainHeight=420px, noWindowScrollFight=true |
