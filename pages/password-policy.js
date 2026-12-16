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
 * MIN and CLASSES mirror the project's Supabase Auth settings (minimum 10 and
 * leaked-password protection, both 2026-11-30; required character classes seen
 * live on 2026-12-15, when a 31-character passphrase was refused with
 * weak_password / reasons ["characters"]). They are deliberately the only
 * constants: if a setting moves, this file is the only thing that has to
 * follow, and the rules a person reads can never disagree with the check they
 * then fail.
 *
 * The 2026-12-15 defect, found walking a real signup before a demo: RULES said
 * "a long phrase works better than a short complicated one" while the server
 * demanded a capital, a number and a symbol, and `explain` flattened EVERY
 * weak_password refusal into "at least 10 characters" -- so a 31-character
 * passphrase was refused with a message that was both wrong and impossible to
 * act on. A refusal must name the rule it actually broke.
 */
(function (root) {
  'use strict';

  var MIN = 10;

  /* Each class the server requires, with the words to say when it is missing.
   * `test` is what the page checks; `want` is what the person is told. */
  var CLASSES = [
    { key: 'lower', test: /[a-z]/, want: 'a lowercase letter' },
    { key: 'upper', test: /[A-Z]/, want: 'a capital letter' },
    { key: 'digit', test: /[0-9]/, want: 'a number' },
    // Everything Supabase's own symbol set lists, which is every printable
    // character that is not a letter or a digit.
    { key: 'symbol', test: /[!@#$%^&*()_+\-=\[\]{};'\\:"|<>?,.\/`~]/, want: 'a symbol' }
  ];

  var WANTED = CLASSES.map(function (c) { return c.want; });

  var RULES = 'At least ' + MIN + ' characters, including '
    + WANTED.slice(0, -1).join(', ') + ' and ' + WANTED[WANTED.length - 1] + '. '
    + 'A password found in a known data breach is refused.';

  /** The classes this password is missing, in the order they are stated. */
  function missing(pw) {
    return CLASSES.filter(function (c) { return !c.test.test(pw); }).map(function (c) { return c.want; });
  }

  /** "a capital letter and a symbol", "a number", "a capital letter, a number and a symbol". */
  function listed(parts) {
    if (parts.length === 1) return parts[0];
    return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
  }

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
    var gaps = missing(pw);
    if (gaps.length) {
      return { ok: false, message: 'Password still needs ' + listed(gaps) + '.' };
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
    var reasons = (error && error.weak_password && error.weak_password.reasons) || [];
    if (!Array.isArray(reasons)) reasons = [];
    // A leaked password is its own refusal and says what to do next, so it is
    // read before the generic weak-password branches.
    if (/leak|pwned|breach|compromis/.test(low) || reasons.indexOf('pwned') !== -1) {
      return 'That password appears in a known data breach, so it cannot be used here. '
        + 'Pick a different one.';
    }
    // The server names which rule broke. Saying "too short" over a long
    // password that was missing a symbol is the defect this branch exists for.
    if (reasons.indexOf('characters') !== -1
        || /at least one character of each|contain at least one/.test(low)) {
      return 'Password must include ' + listed(WANTED) + '.';
    }
    if (reasons.indexOf('length') !== -1
        || /at least \d+ characters|password should be at least/.test(low)) {
      return 'Password must be at least ' + MIN + ' characters.';
    }
    if (code === 'weak_password' || (/password/.test(low) && /weak|insecure/.test(low))) {
      return 'That password is too weak. ' + RULES;
    }
    return raw || 'Could not set that password.';
  }

  var api = { MIN: MIN, RULES: RULES, CLASSES: CLASSES, check: check, explain: explain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SiloPasswordPolicy = api;
}(typeof window !== 'undefined' ? window : globalThis));
