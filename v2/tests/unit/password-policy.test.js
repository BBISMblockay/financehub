/* SILO's password rules: said before they are enforced, and enforced the same
 * way everywhere (pages/password-policy.js).
 *
 * The defect (Blake 2026-12-04, a real signup): "the password requirements
 * weren't evident and caused him to have to send a magic link after small
 * failure on create acconut". Every password box checked its own number -- 6 on
 * the sign-in page, 8 on set-password -- while Supabase Auth refuses anything
 * under 10 and refuses a password found in a known breach. So the page passed a
 * password the server would not take, and the refusal arrived in Supabase's
 * wording, about a rule the page had never mentioned.
 *
 * What is pinned here: the rules TEXT exists and names both rules, the check
 * agrees with the number in that text, the server's own refusals are rewritten,
 * and no password box is left with its own private minimum.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createReporter } = require('../lib/assert');
const { loadPages } = require('../lib/load');

const r = createReporter('password-policy');
const P = loadPages(['password-policy.js']).SiloPasswordPolicy;
const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

r.test('the rules are a sentence a person can act on, and name BOTH rules', () => {
  r.truthy(typeof P.RULES === 'string' && P.RULES.length > 20, P.RULES);
  r.truthy(P.RULES.includes(String(P.MIN)), 'the rules must name the minimum: ' + P.RULES);
  r.truthy(/breach|leak/i.test(P.RULES),
    'a leaked password is refused, and that is not guessable: ' + P.RULES);
});

r.test('the check agrees with the number the rules state', () => {
  // A page that says 10 and accepts 9 is the original bug with a new number.
  r.eq(P.check('x'.repeat(P.MIN)).ok, true);
  r.eq(P.check('x'.repeat(P.MIN - 1)).ok, false);
  r.truthy(P.check('x'.repeat(P.MIN - 1)).message.includes(String(P.MIN)),
    P.check('x'.repeat(P.MIN - 1)).message);
  // It says how short it actually is, so nobody counts characters by hand.
  r.truthy(/is 9/.test(P.check('x'.repeat(9)).message), P.check('x'.repeat(9)).message);
  r.eq(P.check('').ok, false);
  r.eq(P.check(undefined).ok, false);
  r.eq(P.check(null).ok, false);
});

r.test('the minimum is at least what Supabase Auth is configured with', () => {
  // Raising the server setting without raising this would put the refusal back
  // where it cannot be explained. 10 is the setting as of 2026-11-30.
  r.truthy(P.MIN >= 10, 'MIN is ' + P.MIN);
});

r.test('Supabase’s own refusals are rewritten as the rule they broke', () => {
  const short = P.explain({ code: 'weak_password', message: 'Password should be at least 10 characters.' });
  r.truthy(short.includes(String(P.MIN)), short);
  const leaked = P.explain({ message: 'This password has been leaked in a data breach.' });
  r.truthy(/data breach/i.test(leaked), leaked);
  r.truthy(/different one|long phrase/i.test(leaked),
    'say what to do next, not just what went wrong: ' + leaked);
  // Anything unrecognised is passed through rather than swallowed.
  r.eq(P.explain({ message: 'Email rate limit exceeded' }), 'Email rate limit exceeded');
  r.truthy(P.explain(null).length > 0, 'a missing error still produces something to show');
});

r.test('no password box keeps a private minimum of its own', () => {
  for (const file of ['login.html', 'set-password.html']) {
    const src = read('pages', file);
    r.truthy(src.includes('password-policy.js'),
      file + ' must load the shared rules');
    r.truthy(src.includes('SiloPasswordPolicy.check'),
      file + ' must enforce them through the shared check');
    r.truthy(src.includes('SiloPasswordPolicy.explain'),
      file + ' must rewrite the server refusal');
    r.truthy(!/at least (6|7|8|9) characters/.test(src),
      file + ' still states a minimum the server will not honour');
  }
});

r.test('the rules are shown next to every new-password field', () => {
  const login = read('pages', 'login.html');
  // Both panels: the invite join and Create account. A rules line under one of
  // them only is how this shipped half-fixed.
  for (const id of ['joinPwRules', 'signupPwRules']) {
    r.truthy(login.includes('id="' + id + '"'), 'login.html is missing ' + id);
  }
  r.truthy(login.includes('SiloPasswordPolicy') && login.includes('.RULES'),
    'the rules line must be painted from the module, not retyped in the markup');
  r.truthy(read('pages', 'set-password.html').includes('id="pwRules"'),
    'set-password.html is missing its rules line');
  // The placeholder used to BE the rule, and said 6.
  r.truthy(!/placeholder="Minimum 6 characters"/.test(login),
    'the old placeholder still states six characters');
});

process.exit(r.summary().fail ? 1 : 0);
