// model-request-lib.mjs: effort on every request, forced tools only where the
// model accepts one. Run: node supabase/functions/silo-chat/model-request.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveEffort, forcedToolChoiceSupported, modelRequestControls, steerForcedTool, bankChatModel, BANK_CHAT_MODELS, DEFAULT_CHAT_EFFORT, DEFAULT_CHAT_MODEL } from './model-request-lib.mjs';

test('effort is always set, and a bad secret falls back to the default', () => {
  assert.equal(resolveEffort('HIGH'), 'high');
  assert.equal(resolveEffort('turbo'), DEFAULT_CHAT_EFFORT);
  assert.equal(resolveEffort(undefined), 'medium');
  assert.deepEqual(modelRequestControls({ model: 'claude-sonnet-5', effort: undefined }), { output_config: { effort: 'medium' } });
});

test('models that 400 on a forced tool are never sent one', () => {
  for (const m of ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-opus-5-6', 'claude-fable-5-2', 'claude-mythos-5-1']) {
    assert.equal(forcedToolChoiceSupported(m), false, m);
    assert.equal(modelRequestControls({ model: m, effort: 'medium', forceTool: 'x' }).tool_choice, undefined, m);
  }
  for (const m of ['claude-sonnet-5', 'claude-haiku-5-5', 'claude-opus-5']) {
    assert.deepEqual(modelRequestControls({ model: m, effort: 'medium', forceTool: 'x' }).tool_choice, { type: 'tool', name: 'x' }, m);
  }
});

test('forceAnswer is tool_choice none on every model', () => {
  assert.deepEqual(modelRequestControls({ model: 'claude-sonnet-5-6', effort: 'low', forceAnswer: true, forceTool: 'x' }).tool_choice, { type: 'none' });
});

test('an unforced tool is steered on the last user turn only, without changing the caller transcript', () => {
  const msgs = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'r' }] }];
  const out = steerForcedTool(msgs, { model: 'claude-sonnet-5-6', forceTool: 'build_tool' });
  assert.equal(out.length, 3);
  assert.equal(out[2].content.length, 2);
  assert.match(out[2].content[1].text, /build_tool/);
  assert.equal(msgs[2].content.length, 1, 'caller transcript mutated');
  assert.equal(steerForcedTool(msgs, { model: 'claude-sonnet-5', forceTool: 'build_tool' }), msgs);
  assert.equal(steerForcedTool(msgs, { model: 'claude-sonnet-5-6', forceAnswer: true, forceTool: 'x' }), msgs);
  const s = steerForcedTool([{ role: 'user', content: 'make a board' }], { model: 'claude-sonnet-5-6', forceTool: 'b' });
  assert.deepEqual(s[0].content[0], { type: 'text', text: 'make a board' });
});

test('a named model counts only in a workspace that allows the bank, and only from the list', () => {
  const on = { scenario_bank: 'allowed' };
  for (const m of BANK_CHAT_MODELS) {
    assert.equal(bankChatModel(m, on, 'claude-live'), m);
    for (const meta of [null, undefined, {}, { scenario_bank: 'no' }, 'allowed']) assert.equal(bankChatModel(m, meta, 'claude-live'), 'claude-live');
  }
  for (const m of [undefined, null, 5, '', 'claude-opus-5-6']) assert.equal(bankChatModel(m, on, 'claude-live'), 'claude-live');
});

test('the live default is a model the bank compared, and it is never sent a forced tool', () => {
  assert.ok(BANK_CHAT_MODELS.includes(DEFAULT_CHAT_MODEL));
  const sent = modelRequestControls({ model: DEFAULT_CHAT_MODEL, effort: undefined, forceTool: 'build_tool' });
  assert.equal(forcedToolChoiceSupported(DEFAULT_CHAT_MODEL) ? 'forced' : sent.tool_choice, undefined);
});
