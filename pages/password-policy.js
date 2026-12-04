/* What SILO's password rules ARE, in one place, said before they are enforced.
 *
 * The defect this exists for (Blake 2026-12-04, about a real signup): "the
 * password requirements weren't evident and caused him to have to send a magic
 * link after small failure on create acconut". Every password box in SILO
 * checked `length < 6` and said nothing up front, while Supabase Auth is
 * configured with a minimum of 10 AND leaked-password protection on. So a
 * password of 7 characters passed the page, was refused by the server in
 * Supabase's own wording, and the person went looking for another way in.
 *
 * Two jobs, and they are separate on purpose:
 *   RULES  -- shown next to the field BEFORE anything is typed.
 *   check  -- the same rules, enforced in the page, so the common failure
 *             never needs a round trip to be explained.
 *   explain -- Supabase's own refusal, rewritten as the rule it broke. The
 *             server stays the authority: a rule we do not mirror here still
 *             comes back in words a person can act on.
 *
 * MIN mirrors the project's Supabase Auth setting (minimum 10, leaked-password
 * protection enabled 2026-11-30). It is deliberately ONE constant: if the
 * setting moves, this file is the only thing that has to follow, and the rules
 * a person reads can never disagree with the check they then fail.
 */
(function (root) {
  'use strict';

  var MIN = 10;

  var RULES = 'At least ' + MIN + ' characters. A password found in a known data breach is refused, '
    + 'so a long phrase works better than a short complicated one.';

  /** Is this password acceptable to the page? { ok, message }.
   *
   * Only the rules SILO can judge locally. Whether a password has been leaked
   * is the server's call, and nothing here guesses at it. */
  function check(password) {
    var pw = typeof password === 'string' ? password : '';
    if (!pw) return { ok: false, message: 'Enter a password.' };
    if (pw.length < MIN) {
      return {
        ok: false,
        message: 'Password must be at least ' + MIN + ' characters — that one is ' + pw.length + '.',
      };
    }
    return { ok: true, message: '' };
  }

  /** Supabase's refusal, in SILO's words. Anything unrecognised is returned as
   *  it came, because a refusal nobody rewrote is still better than a generic
   *  "could not create your account". */
  function explain(error) {
    var raw = (error && (error.message || error.msg)) || (typeof error === 'string' ? error : '');
    var code = (error && (error.code || error.error_code)) || '';
    var low = String(raw).toLowerCase();
    if (code === 'weak_password' || /at least \d+ characters|password should be at least/.test(low)) {
      return 'Password must be at least ' + MIN + ' characters.';
    }
    if (/leak|pwned|breach|compromis/.test(low)) {
      return 'That password appears in a known data breach, so it cannot be used here. '
        + 'Pick a different one — a long phrase is the easiest way to pass.';
    }
    if (/password/.test(low) && /weak|insecure/.test(low)) {
      return 'That password is too weak. ' + RULES;
    }
    return raw || 'Could not set that password.';
  }

  var api = { MIN: MIN, RULES: RULES, check: check, explain: explain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SiloPasswordPolicy = api;
}(typeof window !== 'undefined' ? window : globalThis));
