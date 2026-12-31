---
"@qwik.dev/partytown": patch
---

fix: functions declared at the top level of a script are added to `window`, so other scripts can call them without `globalFns`.
