## 2027-01-01: a tracker of recent mail keeps its place

- `20270101165000_tracker_reading_place.sql`: `silo_build_reading`, one row a tracker, holds the time it has read up to and
  the stretches not finished (times, page marks and the ids it knows its pages by, no mail). Service role only, no policy on purpose.
  `silo_build_store_run_v3` is `silo_build_store_run_v2` plus that place, in one save; v2 is unchanged and still called for
  everything else.
