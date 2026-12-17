## Today: shared Ask SILO workspace preview

On a preview build, open `/v2/today.html?canvas=beacon&ask=shared` and choose Ask SILO.
The workspace uses the standalone chat's real conversation, formatted answers, query
and source disclosures, report saving, training, tool directory, and approval handlers.
It hides Beacon cost display, not billing enforcement. Reload restores the open panel
and identity-scoped conversation in the same tab. Back to Today leaves the canvas and
in-flight chat mounted. Neither the default Today route nor permissions change.

The workspace catalog and executions remain those granted by the server. No new
background connector executions, reusable workflow builder, or user notebooks ship
here; those are separate from reusing the existing foreground workspace.
