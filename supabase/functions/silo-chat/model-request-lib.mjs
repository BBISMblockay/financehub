// What every Ask SILO model request says about HOW the model works: effort,
// and whether a tool can be forced. Pure, so it is tested without a network.
//
// Effort is set on every request rather than left to the model's default,
// because the defaults differ by model: Claude Sonnet 5 runs at "high",
// Claude Sonnet 5.6 at "medium". Leaving it unset would make a model switch
// change two things at once, and a comparison between models meaningless.

export const CHAT_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const DEFAULT_CHAT_EFFORT = 'medium';

/** The model Ask SILO answers on unless the CHAT_MODEL secret names another.
 *  One constant for silo-chat and silo-chat-prompt-warm: a cache entry belongs
 *  to one model, so warming on a different one pays for an entry no question
 *  can read. Needs an ai_provider_rates row. */
export const DEFAULT_CHAT_MODEL = 'claude-sonnet-5-6';

/** The effort a request runs at: the configured value when it is one the API
 *  knows, otherwise the default. A typo in the secret must not 400 every ask.
 *  @param {string | null | undefined} configured
 *  @returns {string} */
export function resolveEffort(configured) {
  const v = String(configured || '').trim().toLowerCase();
  return CHAT_EFFORTS.includes(v) ? v : DEFAULT_CHAT_EFFORT;
}

/** The models a scenario-bank ask may name, so two can be compared on the same
 *  asks before the default changes for everyone. Each has an ai_provider_rates
 *  row; anything else is ignored. */
export const BANK_CHAT_MODELS = Object.freeze(['claude-sonnet-5', 'claude-sonnet-5-6', 'claude-haiku-5-5']);

/** The model one request runs on: the one it names, only in a workspace that
 *  allows the bank (entities.meta.scenario_bank) and only from the list above.
 *  @param {unknown} asked the request's bank_model
 *  @param {unknown} meta the active workspace's entities.meta
 *  @param {string} fallback the platform's model
 *  @returns {string} */
export function bankChatModel(asked, meta, fallback) {
  const allowed = meta && typeof meta === 'object'
    && /** @type {Record<string, unknown>} */ (meta).scenario_bank === 'allowed';
  return allowed && typeof asked === 'string' && BANK_CHAT_MODELS.includes(asked) ? asked : fallback;
}

/** Whether the model accepts tool_choice {type:'tool'} (or 'any'). The 5.5
 *  and 5.6 Sonnet/Opus models, and Fable/Mythos 5.1 onward, answer a forced
 *  tool with a 400, so on those the request leaves the choice to the model
 *  and the prompt does the steering.
 *  @param {string | null | undefined} model
 *  @returns {boolean} */
export function forcedToolChoiceSupported(model) {
  const m = String(model || '').toLowerCase();
  if (/^claude-(sonnet|opus)-5-\d/.test(m)) return false;
  if (/^claude-(fable|mythos)-5-\d/.test(m)) return false;
  return true;
}

/** The request fields that control the model's behaviour for one round.
 *  @param {{ model: string, effort: string, forceAnswer?: boolean, forceTool?: string }} o
 *  @returns {{ output_config: { effort: string }, tool_choice?: object }} */
export function modelRequestControls({ model, effort, forceAnswer = false, forceTool }) {
  const out = { output_config: { effort: resolveEffort(effort) } };
  if (forceAnswer) out.tool_choice = { type: 'none' };
  else if (forceTool && forcedToolChoiceSupported(model)) out.tool_choice = { type: 'tool', name: forceTool };
  return out;
}

/** On a model that refuses a forced tool, the same intent is carried as one
 *  line appended to the LAST user turn, for this round only (the caller's own
 *  transcript is not changed). Any other case returns the messages untouched.
 *  @param {Array<{ role: string, content: unknown }>} messages
 *  @param {{ model: string, forceAnswer?: boolean, forceTool?: string }} o
 *  @returns {Array<{ role: string, content: unknown }>} */
export function steerForcedTool(messages, { model, forceAnswer = false, forceTool }) {
  if (forceAnswer || !forceTool || forcedToolChoiceSupported(model)) return messages;
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user') return messages;
  const line = { type: 'text', text: `Your next step is a call to the ${forceTool} tool. Make that call now, before any reply text.` };
  const content = typeof last.content === 'string'
    ? [{ type: 'text', text: last.content }, line]
    : Array.isArray(last.content) ? [...last.content, line] : [line];
  return [...messages.slice(0, -1), { ...last, content }];
}
