## Build versions and typing

20261229020000: `silo_build_before_write` keeps one version per sitting of typing: the owner's rows-only save within ten minutes of the last version they made of the same title and spec bumps `version` without archiving. A changed title or spec, a row that goes, and every scheduled run still archive the version before. The newest 50 archived versions stay, whatever their numbers. So no archived version at or after N means the design is still what it was at N, which is what the canvas checks before it lays an earlier answer's change on a build.
