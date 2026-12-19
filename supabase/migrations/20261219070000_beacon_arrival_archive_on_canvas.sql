-- 20261219070000 -- the PO arrival and launch archive reviews run on the canvas.
--
-- Both have had a canvas review (v2/beacon-po-arrival.js,
-- v2/beacon-launch-archive.mjs) reachable only by exact phrases, so their
-- catalog rows said 'page' (20261219043000: "the model has no tool for it").
-- silo-chat's review selector now offers them (beacon-skill-selection.mjs
-- CANVAS_WORK), so they are run in place. Nothing is switched active: the
-- review re-finds the record and saves only on the person's press.
-- The arrival save requires po_builder_can_write() (v2/beacon-po-arrival.js),
-- so its row carries that gate: SILO offers it only to people the save will
-- accept (review of #1869). Idempotent.
update public.silo_action_capabilities
   set catalog_state = 'canvas'
 where capability in ('set_po_arrival', 'archive_launch')
   and catalog_state = 'page';

update public.silo_action_capabilities
   set gate = 'po_builder_can_write'
 where capability = 'set_po_arrival'
   and gate is null;
