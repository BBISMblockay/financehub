-- Three more dashboard visuals: bubble, treemap and range.
--
-- The CHECK on visual_type is the only part of a visual that needs a
-- migration. What each one plots lives in the schemaless visual_config, as do
-- the options that ship beside them (a bar's target, bars in table cells,
-- small charts, and the board's arrangement).
--
-- Additive: no existing row changes, and every type the CHECK admitted before
-- it still admits.
alter table public.dashboard_widgets
  drop constraint if exists dashboard_widgets_visual_type_check;

alter table public.dashboard_widgets
  add constraint dashboard_widgets_visual_type_check
  check (visual_type in (
    'table', 'kpi', 'bar', 'line', 'donut', 'matrix', 'section', 'answer',
    'combo', 'heatmap', 'waterfall', 'bubble', 'treemap', 'range'
  ));

comment on column public.dashboard_widgets.visual_type is
  'Which visual draws this widget: table, kpi, bar, line, donut, matrix, combo, heatmap, waterfall, bubble, treemap, range, section or answer. matrix/heatmap read row_field (down) x x_field (across) with y_field as the cell measure -- matrix prints it, heatmap colours it. combo plots visual_config.measures with line_measures drawn as lines on a second axis. waterfall reads the query''s own row order as the bridge order. bubble places x_field by bubble_x and bubble_y, sized by bubble_size. treemap sizes x_field by y_field inside an optional group_field. range draws range_from to range_to per x_field, with range_mid as the typical mark. A section is a heading with no report_id -- its title is its content. An answer REQUIRES report_id and renders that report''s saved answer text as markdown.';
