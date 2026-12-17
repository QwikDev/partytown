---
'@qwik.dev/partytown': patch
---

fix: `'webkit' in window` no longer reports `true` in the worker when `window.webkit` is undefined, which made gtag.js throw and drop GA4 page_view events
