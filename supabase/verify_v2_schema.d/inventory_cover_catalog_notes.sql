-- ── Inventory cover catalog notes (20261219030000) ──
-- Ask SILO's map names the never-filled inventory columns and where cover lives.
select case
  when (select count(*) from public.silo_chat_schema_catalog
         where relname in ('inventory_on_hand_current_v', 'inventory_workboard_v')
           and description like '%EMPTY COLUMNS: qty_sold_30d%') < 2
    then 'MISSING inventory cover notes in silo_chat_schema_catalog'
  else 'OK' end as inventory_cover_catalog_notes;
