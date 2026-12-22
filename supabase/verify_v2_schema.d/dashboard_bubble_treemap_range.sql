-- ── Dashboard visuals: bubble, treemap, range (20261222193500) ──
-- Every type a page can save, old and new: a later re-create of this CHECK
-- from a stale list would refuse a Save, not a draw.
select case
  when d.def is null then 'MISSING — dashboard_widgets.visual_type CHECK; run 20261222193500'
  when exists (select 1 from unnest(array['table','kpi','bar','line','donut','matrix','section','answer',
                                          'combo','heatmap','waterfall','bubble','treemap','range']) t(v)
                where position('''' || t.v || '''' in d.def) = 0)
    then 'MISSING — dashboard_widgets.visual_type CHECK does not admit every visual the page offers; run 20261222193500'
  else 'ok'
end as dashboard_bubble_treemap_range
from (select (select pg_get_constraintdef(oid) from pg_constraint
               where conname = 'dashboard_widgets_visual_type_check'
                 and conrelid = to_regclass('public.dashboard_widgets')) as def) d;
