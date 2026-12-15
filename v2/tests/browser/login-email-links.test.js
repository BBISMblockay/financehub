/* pages/login.html, signed out, driven for real: what a person sees when an
 * emailed link is dead or their email is unconfirmed, and what Resend sends.
 *
 * The shared harness's Supabase stand-in is always signed in, which is right
 * for every app page and wrong here, so this suite routes its own stand-in
 * (registered after startSuite(), so it wins) that is signed out and records
 * the auth calls the page makes. */
'use strict';

const { startSuite } = require('../lib/harness');
const { createReporter } = require('../lib/assert');

const R = createReporter('login-email-links (browser)');

const FAKE_AUTH = `
(function () {
  window.__AUTH_CALLS__ = [];
  var rec = function (name, args) { window.__AUTH_CALLS__.push({ name: name, args: args }); };
  window.supabase = { createClient: function () { return {
    auth: {
      getSession: function () {
        return new Promise(function (res) { setTimeout(function () { res({ data: { session: null }, error: null }); }, 0); });
      },
      onAuthStateChange: function () { return { data: { subscription: { unsubscribe: function () {} } } }; },
      signInWithPassword: function (a) {
        rec('signInWithPassword', a);
        var e = new Error('Email not confirmed'); e.code = 'email_not_confirmed'; e.status = 400;
        return Promise.resolve({ data: { user: null, session: null }, error: e });
      },
      signUp: function (a) {
        rec('signUp', a);
        // A refusal only the SERVER can make -- a leaked password is not
        // something the page can judge, so this is the one path where the
        // explanation arrives from Supabase with the dialog still open.
        if (window.__SIGNUP_REFUSES__) {
          var w = new Error('Password is known to be weak and easy to guess, please choose a different one.');
          w.code = 'weak_password'; w.status = 422;
          w.weak_password = { reasons: ['pwned'] };
          return Promise.resolve({ data: { user: null, session: null }, error: w });
        }
        return Promise.resolve({ data: { user: { id: 'u1', identities: [{ id: 'i1' }] }, session: null }, error: null });
      },
      resend: function (a) {
        rec('resend', a);
        if (window.__RESEND_FAILS__) return Promise.resolve({ data: null, error: { message: 'For security purposes, you can only request this after 42 seconds.' } });
        return Promise.resolve({ data: {}, error: null });
      },
      resetPasswordForEmail: function () { return Promise.resolve({ error: null }); },
      signInWithOtp: function () { return Promise.resolve({ error: null }); },
      signOut: function () { return Promise.resolve({ error: null }); }
    },
    from: function () { throw new Error('no table reads expected while signed out'); },
    rpc: function () { throw new Error('no rpc expected while signed out'); }
  }; } };
})();`;

const CONFIG = `window.__SILO_CONFIG__ = {
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_ANON_KEY: '${'k'.repeat(60)}',
  EXPECT_EMAIL_CONFIRMATION: true,
  setActiveCompany: function () {}
};`;

const NEXT = '/v2/company-onboarding.html?invite=abc123';

(async () => {
  const suite = await startSuite();
  await suite.context.route('**/cdn.jsdelivr.net/**supabase**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: FAKE_AUTH }));
  await suite.context.route('**/pages/config.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: CONFIG }));

  const visible = (page, sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && !el.classList.contains('hidden') && !el.closest('.hidden');
  }, sel);
  const status = (page) => page.evaluate(() => document.getElementById('status').textContent);
  const calls = (page, name) => page.evaluate((n) => window.__AUTH_CALLS__.filter((c) => c.name === n), name);
  const settle = (page) => page.waitForTimeout(250);
  const open = async (url) => {
    const page = await suite.context.newPage();
    page.on('pageerror', (e) => { console.log('  [pageerror] ' + e.message); });
    await page.goto(suite.base + url, { waitUntil: 'domcontentloaded' });
    await settle(page);
    return page;
  };

  try {
    // 1. A dead link lands with the reason in the hash.
    {
      const page = await open('/pages/login.html?next=' + encodeURIComponent(NEXT) +
        '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
      const text = await status(page);
      R.ok('an expired link says so', /expired or was already used/.test(text), text);
      R.ok('it says what to do if already confirmed', /already confirmed your email, sign in/.test(text), text);
      R.ok('the Resend button is offered', await visible(page, '#btnResend'));
      R.ok('the owner-signup dialog does NOT open over it (they already have an account)',
        !(await page.evaluate(() => document.getElementById('dlgSignup').open)));
      const href = await page.evaluate(() => location.pathname + location.search + location.hash);
      R.ok('the error is scrubbed from the address, next kept',
        href === '/pages/login.html?next=' + encodeURIComponent(NEXT), href);

      // Resend with no email typed: asks for one, sends nothing.
      await page.click('#btnResend');
      await settle(page);
      R.ok('resend with an empty Email field asks for one', /Enter your email/.test(await status(page)), await status(page));
      R.ok('...and sends nothing', (await calls(page, 'resend')).length === 0);

      await page.fill('#email1', 'joel@example.com');
      await page.click('#btnResend');
      await settle(page);
      const sent = await calls(page, 'resend');
      R.ok('resend sends exactly one signup confirmation', sent.length === 1 && sent[0].args.type === 'signup', JSON.stringify(sent));
      R.ok('for the typed email', sent[0] && sent[0].args.email === 'joel@example.com');
      const redirect = sent[0] && sent[0].args.options && sent[0].args.options.emailRedirectTo;
      R.ok('the new link returns to company setup (next carried)',
        typeof redirect === 'string' && redirect.includes('next=' + encodeURIComponent(NEXT)), redirect);
      R.ok('the redirect carries no stale error', typeof redirect === 'string' && !/error/.test(redirect), redirect);
      R.ok('the confirmation message is true whatever the account state',
        /If joel@example\.com still needs confirming/.test(await status(page)), await status(page));

      // Supabase's rate limit is shown as it is.
      await page.evaluate(() => { window.__RESEND_FAILS__ = true; });
      await page.click('#btnResend');
      await settle(page);
      R.ok('a rate-limited resend shows Supabase\'s own reason', /after 42 seconds/.test(await status(page)), await status(page));
      await page.close();
    }

    // 2. Signing in to an unconfirmed account.
    {
      const page = await open('/pages/login.html');
      R.ok('a plain visit shows no resend button', !(await visible(page, '#btnResend')));
      await page.fill('#email1', 'joel@example.com');
      await page.fill('#password', 'secret123');
      await page.click('#btnLogin');
      await settle(page);
      const text = await status(page);
      R.ok('"Email not confirmed" is explained, not shown raw', /hasn't been confirmed yet/.test(text), text);
      R.ok('...with the Resend button', await visible(page, '#btnResend'));
      // Switching tabs clears the status and must take the button with it.
      await page.click('#tabMagic');
      R.ok('switching tabs hides the resend button with the message', !(await visible(page, '#btnResend')));
      await page.close();
    }

    // 3. Creating the account: the message says the email link is the next step.
    {
      const page = await open('/pages/login.html?next=' + encodeURIComponent(NEXT));
      R.ok('the owner-signup dialog opens on a company-setup invite',
        await page.evaluate(() => document.getElementById('dlgSignup').open));
      await page.fill('#name3', 'Joel');
      await page.fill('#email3', 'joel@example.com');
      await page.fill('#password3', 'A-long-enough-passphrase-1!');
      await page.click('#btnSignup');
      await settle(page);
      const text = await status(page);
      R.ok('after signup the page says to click the emailed link', /We emailed a confirmation link to joel@example\.com/.test(text), text);
      R.ok('...and that signing in first is not needed', /no need to sign in first/.test(text), text);
      R.ok('...with Resend ready and the email prefilled',
        (await visible(page, '#btnResend')) && (await page.inputValue('#email1')) === 'joel@example.com');
      await page.close();
    }

    // 4. The password rules: visible BEFORE anything is typed, and enforced in
    //    the page rather than by Supabase in its own wording. A real founder
    //    hit the server's refusal and went off to a magic link instead.
    {
      const page = await open('/pages/login.html?next=' + encodeURIComponent(NEXT));
      const rules = await page.textContent('#signupPwRules');
      R.ok('the rules are on screen before the first keystroke', /10 characters/.test(rules || ''), rules);
      R.ok('...including the one nobody could guess', /breach/i.test(rules || ''), rules);
      // And the classes the server demands, which a passphrase alone does not
      // satisfy: the rules line advertised "a long phrase" while Supabase was
      // refusing one for want of a capital (found on a live signup, 2026-12-15).
      R.ok('...and the character classes it will actually be judged on',
        /capital letter/.test(rules || '') && /symbol/.test(rules || ''), rules);
      await page.fill('#name3', 'Joel');
      await page.fill('#email3', 'joel@example.com');
      await page.fill('#password3', 'secret123');
      await page.click('#btnSignup');
      await settle(page);
      const said = await status(page);
      R.ok('a too-short password is refused by the PAGE, saying the rule',
        /at least 10 characters/.test(said), said);
      R.ok('...and nothing was sent to Supabase', !(await page.evaluate(() =>
        (window.__AUTH_CALLS__ || []).some((c) => c.name === 'signUp'))),
        'signUp must not be called with a password the server would refuse');
      // The form is in a <dialog>: the page-level #status sits BEHIND it, so a
      // refusal written only there is a refusal nobody reads -- which is how a
      // refused password looked like a button that did nothing.
      const inDialog = await page.evaluate(() => {
        const dlg = document.getElementById('dlgSignup');
        const box = document.getElementById('signupStatus');
        return {
          open: !!dlg && dlg.open,
          inside: !!box && !!dlg && dlg.contains(box),
          shown: !!box && !box.classList.contains('hidden'),
          said: box ? box.textContent : '',
        };
      });
      R.ok('the refusal is readable while the dialog is still open',
        inDialog.open && inDialog.inside && inDialog.shown, JSON.stringify(inDialog));
      R.ok('...and it is the rule, not a generic failure',
        /at least 10 characters/.test(inDialog.said), inDialog.said);
      await page.close();
    }

    // 4b. A LONG password the server will refuse for its character classes:
    //     the path that produced "Create account did nothing" on a real signup.
    {
      const page = await open('/pages/login.html?next=' + encodeURIComponent(NEXT));
      await page.fill('#name3', 'Joel');
      await page.fill('#email3', 'joel@example.com');
      await page.fill('#password3', 'orange-harbor-lantern-2026-demo');
      await page.click('#btnSignup');
      await settle(page);
      const said = await page.evaluate(() => {
        const box = document.getElementById('signupStatus');
        return box && !box.classList.contains('hidden') ? box.textContent : '';
      });
      R.ok('a 31-character passphrase is refused inside the dialog', !!said, said);
      R.ok('...for the class it is missing, never for its length',
        /capital/.test(said) && !/10 characters/.test(said), said);
      await page.close();
    }

    // 4c. The refusal the page cannot make itself: a leaked password. It comes
    //     back from Supabase with the dialog still open, so it has to be
    //     readable there too, in SILO's words and not Supabase's.
    {
      const page = await open('/pages/login.html?next=' + encodeURIComponent(NEXT));
      await page.evaluate(() => { window.__SIGNUP_REFUSES__ = true; });
      await page.fill('#name3', 'Joel');
      await page.fill('#email3', 'joel@example.com');
      await page.fill('#password3', 'Orange-Harbor-Lantern-2026!');
      await page.click('#btnSignup');
      await settle(page);
      const seen = await page.evaluate(() => {
        const box = document.getElementById('signupStatus');
        const dlg = document.getElementById('dlgSignup');
        return { open: !!dlg && dlg.open, said: box && !box.classList.contains('hidden') ? box.textContent : '' };
      });
      R.ok('a server refusal is readable without closing the dialog', seen.open && !!seen.said, JSON.stringify(seen));
      R.ok('...rewritten as the rule it broke', /data breach/i.test(seen.said), seen.said);
      await page.close();
    }
  } finally {
    await suite.close();
  }
  const s = R.summary();
  process.exit(s.fail ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
