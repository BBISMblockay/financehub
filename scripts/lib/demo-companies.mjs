// Workspaces kept for a demo or a vendor's app review (`company_settings.is_demo`).
//
// The jobs that go red use this to decide whose trouble is worth a red run.
// A failed read is RETURNED, never treated as "no demo workspaces exist" by
// accident: with nobody named, every company is judged as a real one.
export async function readDemoCompanies(supabase) {
  const { data, error } = await supabase.from('company_settings')
    .select('company_entity_id').eq('is_demo', true);
  if (error) return { companies: new Set(), error: error.message };
  return { companies: new Set((data || []).map((row) => row.company_entity_id).filter(Boolean)), error: null };
}
