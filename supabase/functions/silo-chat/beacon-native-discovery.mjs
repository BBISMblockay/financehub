// Read-only discovery for explicit requests about what exists in this workspace.
// Use the authenticated, workspace-bound caller client. Never use a service client.
const LIMIT = 12;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const clean = (v) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 140) : '';
const markdown = (v) => v.replace(/[\\<>[\]()*_`]/g, '\\$&');

export function matchBeaconNativeDiscovery(question) {
  const q = typeof question === 'string' ? question.trim().replace(/[?.!]+$/, '') : '';
  if (!q || q.length > 200) return null;
  if (/^(?:(?:please )?(?:show|list)(?: me)? (?:my |our |available )?(?:connected (?:tools|apps|integrations)|mcp (?:connections|servers))|(?:what|which) (?:tools|apps|integrations|mcp servers) (?:are connected|do (?:i|we) have connected))$/i.test(q)) {
    return { kind: 'connections' };
  }
  const m = q.match(/^(?:please )?(?:list|show|find)(?: me)? (?:my |our |the )?saved (?:Ask SILO )?reports?(?:(?: (?:named|called|matching|about)) (.{1,80}))?$/i);
  if (m) return { kind: 'reports', term: clean(m[1]) };
  return null;
}

export async function readBeaconNativeDiscovery(caller, match, companyId) {
  if (!UUID.test(companyId ?? '') || !match || !['connections', 'reports'].includes(match.kind)) return null;
  try {
    const connections = match.kind === 'connections';
    let read;
    if (connections) {
      const flag = await caller.rpc('silo_actions_enabled', {});
      if (flag.error || typeof flag.data !== 'boolean') return null;
      if (!flag.data) return { status: 'disabled', answer: 'Connected tools are not enabled in this workspace.', items: [] };
      read = caller.from('silo_mcp_connections_v')
        .select('label,enabled,needs_reauth,has_token,is_actions_only')
        .eq('company_entity_id', companyId).order('label').order('id');
    } else {
      read = caller.from('silo_chat_saved_reports_v').select('title,visibility')
        .eq('company_entity_id', companyId).eq('source', 'ask_silo')
        .is('archived_at', null).order('created_at', { ascending: false }).order('id');
      const term = clean(match.term).slice(0, 80);
      // Treat % and _ as literal parts of a title, not caller-selected pattern wildcards.
      if (term) read = read.ilike('title', '%' + term.replace(/[\\%_]/g, '\\$&') + '%');
    }
    const { data, error } = await read.limit(LIMIT + 1);
    if (error || !Array.isArray(data)) return null;
    const items = data.slice(0, LIMIT).flatMap((row) => {
      const label = clean(connections ? row?.label : row?.title);
      if (!label) return [];
      const state = connections
        ? (!row.enabled ? 'Off' : row.needs_reauth ? 'Sign in again' : !row.has_token ? 'Credential not stored' : row.is_actions_only ? 'Actions only' : 'Configured')
        : (row.visibility === 'private' ? 'Private' : 'Workspace');
      return [{ label, state }];
    });
    const scope = connections ? 'connected tools' : 'saved Ask SILO reports';
    if (!items.length) return { status: 'empty', answer: 'No matching ' + scope + ' are visible to you in this workspace.', items };
    const heading = data.length > LIMIT ? 'Showing the first ' + LIMIT + ' matching ' + scope + ':' : 'Here are the ' + scope + ' visible to you:';
    return {
      status: 'ok',
      answer: heading + '\n\n' + items.map(({ label, state }) => '- ' + markdown(label) + ' (' + state + ')').join('\n'),
      items,
    };
  } catch {
    // Never convert an unavailable lookup into a false "nothing exists" claim.
    return null;
  }
}

