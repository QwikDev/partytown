---
'@qwik.dev/partytown': patch
---

fix: worker `location` now mirrors the main thread document URL instead of `document.baseURI`, so pages with a `<base>` element report the correct location (relative URLs still resolve against the base URL)
