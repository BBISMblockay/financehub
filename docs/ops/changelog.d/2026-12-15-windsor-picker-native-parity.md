## 2026-12-15 — Amazon and Snapchat are grouped as SILO's own in the Windsor picker

`NATIVE_INTEGRATIONS` in `v2/windsor-picker.js` named neither `amazon` nor
`snapchat`, so both were offered as ordinary Windsor sources. Linking one there
counts its spend TWICE — once from the native connector's own rows and once
from Windsor's — which is the same fault the sync core's
`NATIVE_CONNECTION_TABLES` exists to prevent and which Snapchat's own launch
fixed on the server side only.

The browser list no longer has to be remembered separately: the unit suite
derives the requirement from `NATIVE_CONNECTION_TABLES` itself, so a slug the
sync treats as native and the picker does not fails the suite by name
(`DIRECT_SYNC_SOURCES` are shielded by a different mechanism and stay an
explicit, asserted exemption). Dropping Snapchat from the picker is what proves
the guard bites.

Nothing else changes: the picker still offers every source, this only decides
which group a source is shown in and whether it points at SILO's own connector.
