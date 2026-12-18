export function visibleGmailQuestion(input) {
  return String(input || '').split(/\n\n(?:What the person sees on SILO's Today page \(visible monitoring results only; not a list of SILO features, data, or integrations\):\n|About: )/, 1)[0].trim();
}

export function gmailActionItemIntent(history) {
  const turns = (Array.isArray(history) ? history : []).filter(t => t?.role === 'user');
  const latest = visibleGmailQuestion(turns.at(-1)?.content);
  const retry = /^(?:(?:how\s+(?:about|bout)|what\s+about)\s+now|try\s+again|check\s+again)\s*[?.!]*$/i.test(latest);
  const request = retry ? visibleGmailQuestion(turns.at(-2)?.content) : latest;
  if (request.length > 900 || !/\bgmail\b/i.test(request)
      || !/\b(?:check|look|find|read|search|scan|summarize|review|pull|show)\b/i.test(request)
      || !/\b(?:action items?|to[- ]?dos?|follow[- ]?ups?|what needs attention)\b/i.test(request)
      || /\b(?:do not|don't|without|never|don’t|not)\b/i.test(request)
      || /\b(?:send|delete|trash|archive|label|modify|mark|forward|reply)\b/i.test(request)) return null;
  return request;
}

export function selectGmailSearch(connections, mayCall) {
  const choices = (connections || []).filter(c => c.catalog_slug === 'gmail' && c.enabled === true
    && c.has_token === true && c.id && c.label
    && (c.tools || []).some(t => t?.name === 'search_threads' && t?.input_schema?.type === 'object')
    && mayCall(c, 'search_threads').ok);
  return choices.length === 1 ? choices[0] : null;
}

const THREAD_ID = /^[A-Za-z0-9_-]{6,128}$/;
const RECEIPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function gmailReadReceipt(chosen, tool, response) {
  return Boolean(chosen && response?.ok === true && response.source === chosen.label
    && response.tool === tool && typeof response.stored_as === 'string'
    && RECEIPT_ID.test(response.stored_as));
}

export function createGmailReadPlan(chosen, mayCall) {
  let searchAttempted = false;
  let searched = false;
  let followed = 0;
  let readCount = 0;
  const allowedThreads = new Set();
  const usedThreads = new Set();
  const detail = chosen?.tools?.find(t => t?.name === 'get_thread')?.input_schema;
  const idFields = ['thread_id', 'threadId', 'id'].filter(key => detail?.properties?.[key]?.type === 'string');
  const idField = idFields.length === 1 && Array.isArray(detail?.required)
    && detail.required.length === 1 && detail.required[0] === idFields[0] ? idFields[0] : null;
  return {
    authorize(tool, args) {
      if (!chosen || !mayCall(chosen, tool).ok) return null;
      if (tool === 'search_threads' && !searchAttempted) {
        searchAttempted = true;
        return args;
      }
      if (tool !== 'get_thread' || !idField || !searched || followed >= 3
        || !args || Object.keys(args).length !== 1 || !Object.hasOwn(args, idField)) return null;
      const id = args[idField];
      if (!allowedThreads.has(id) || usedThreads.has(id)) return null;
      usedThreads.add(id);
      followed++;
      return { [idField]: id };
    },
    accept(tool, receipt, payload) {
      if (!gmailReadReceipt(chosen, tool, receipt)) return false;
      if (tool === 'get_thread') { readCount++; return true; }
      if (tool !== 'search_threads') return false;
      searched = true;
      // Only recognized Gmail thread rows, not IDs in message bodies, snippets,
      // nested attachments, arbitrary arrays, or a model/client-supplied string.
      if (Array.isArray(payload?.threads)) {
        for (const row of payload.threads.slice(0, 25)) {
          const keys = ['thread_id','threadId','id'].filter(k => Object.hasOwn(row || {}, k));
          if (keys.length !== 1) continue;
          const id = row[keys[0]];
          if (typeof id === 'string' && THREAD_ID.test(id)) allowedThreads.add(id);
        }
      }
      return true;
    },
    status() { return { searched, exact_threads_read: readCount }; },
  };
}

export function authorizeGmailRunnerCall(source, plan, tool, args, initialCompany, active) {
  if (!source || !initialCompany || !active?.ok || active.companyId !== initialCompany) return null;
  const checkedArgs = plan.authorize(tool, args);
  return checkedArgs ? { mode:'call', connection_id:source.id, tool, arguments:checkedArgs } : null;
}

export function gmailCheckedAnswer(answer, intent, plan) {
  if (!intent) return answer;
  return plan.status().searched
    ? answer
    : 'I didn’t verify this against Gmail. No successful Gmail search returned for this request.';
}
