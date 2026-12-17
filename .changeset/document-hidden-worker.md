---
'@qwik.dev/partytown': patch
---

fix: answer `document.hidden` in the worker from the visibility state it already holds, removing a blocking main-thread round trip in `visibilitychange` handlers (e.g. gtag.js)
