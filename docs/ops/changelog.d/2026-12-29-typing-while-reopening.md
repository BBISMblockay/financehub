## 2026-12-29 — Typing in a build while it opens again keeps what was typed

Opening a build that is already on screen reads it again, and the copy on screen can be typed in meanwhile. The
older read then took its place, so the old value showed though the new one was saved. `openSavedBuild` now saves
what was typed first and reads after; a copy that could not be saved stays on screen.
