/* canvas-setup.js -- guided setup, on the canvas.
 *
 * A company that starts on the canvas (entities.meta.canvas_home) has its
 * owner's setup conversation open here by itself, on the step they left. The
 * conversation is v2/onboarding-conversation.js, the same one and the same
 * saved progress /v2/onboarding.html uses; this file only decides when it
 * opens, holds its place in the page, and says no to anyone it is not for.
 *
 * A company without the flag costs one small read and sees no difference.
 */
(function () {
  'use strict';
  const STYLES = ['silo-conversation.css?v=1', 'integration-guides.css?v=1', 'onboarding-conversation.css?v=1'];
  const SCRIPTS = ['onboarding-status.js?v=1', 'integration-guides.js?v=1', 'onboarding-conversation.js?v=1'];
  const ASKED = /^(?:please |can you |can we |let'?s )?(?:continue|resume|start|open|finish|reopen|go back to|back to)(?: with)?(?: my| our| the)?(?: guided| workspace| company)*(?: set ?up| onboarding)[\s.!?]*$/i;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const load = (tag) => new Promise((ok, no) => {
    tag.onload = ok;
    tag.onerror = () => { tag.remove(); no(new Error('Setup could not load.')); };
    document.head.appendChild(tag);
  });
  let _assets = null;
  function assets() {
    if (!_assets) {
      _assets = (async () => {
        await Promise.all(STYLES.map((href) => {
          const l = make('link'); l.rel = 'stylesheet'; l.href = href; return load(l);
        }));
        for (const src of SCRIPTS) { const s = make('script'); s.src = src; await load(s); }
      })();
      _assets.catch(() => { _assets = null; });
    }
    return _assets;
  }

  /**
   * o: db, cfg, company, uid, email, status(msg, tone, ms), back() -> button,
   *    showing() -> is it on screen, open(arrived), home(), busy() -> has the
   *    person already moved on or started typing, focusAsk(), openBoard(id)
   */
  function create(o) {
    const host = make('section', 'tc-setup');
    host.setAttribute('data-canvas-setup', '');
    host.setAttribute('aria-label', 'Set up your workspace');
    host.tabIndex = -1;
    const body = make('div', 'tc-setup-body');
    host.append(o.back(), body);
    body.append(make('p', 'tc-muted', 'Opening your setup…'));

    const row = make('button', 'tc-setup-row');
    row.type = 'button';
    row.hidden = true;
    row.setAttribute('data-continue-setup', '');
    const words = make('span', null, 'Continue setup');
    const count = make('span', 'bcn-mono');
    row.append(words, count, make('span', 'tc-setup-arrow', '→'));
    row.addEventListener('click', () => { void open(); });

    let _on = false;       // this workspace starts on the canvas
    let _why = 'unknown';  // why setup is not for this person, or null
    let _saved = null;     // the progress row as last read
    let _talk = null;      // the conversation, once opened
    let _opening = null;

    function drawRow(session) {
      if (session !== undefined) _saved = session;
      row.hidden = !!_why || (_saved && _saved.status === 'finished');
      words.textContent = _saved ? 'Continue setup' : 'Set up your workspace';
    }

    /** Read who this is for. Nothing is written and nothing opens here. */
    async function read() {
      const co = await o.db.from('entities').select('id, title, meta, created_by').eq('id', o.company.id).maybeSingle();
      if (co.error || !co.data) { _why = 'unread'; return null; }
      _on = window.SiloCanvasHome.on(co.data.meta);
      if (!_on) { _why = 'off'; return null; }
      const me = await o.db.from('entity_memberships').select('role').eq('entity_id', o.company.id).eq('user_id', o.uid).maybeSingle();
      if (me.error) { _why = 'unread'; return null; }
      if (me.data?.role !== 'owner_admin') { _why = 'not_owner'; return null; }
      await assets();
      const gate = window.SiloOnboardingStatus.isEligible({ entity: { ok: true, value: co.data }, membershipRole: me.data.role });
      if (!gate.eligible) { _why = 'off'; return null; }
      const saved = await o.db.from('onboarding_sessions').select('id, status, step')
        .eq('company_entity_id', o.company.id).eq('user_id', o.uid).maybeSingle();
      if (saved.error) { _why = 'unread'; return null; }
      _why = null;
      drawRow(saved.data || null);
      return co.data;
    }

    /** Is setup what this owner should be looking at? Their own unfinished
     *  one is. An owner who never started one is, if they made the company;
     *  an owner who joined it is not sent back through a setup somebody else
     *  has already connected a store in. */
    async function shouldStart(company) {
      if (_saved) return _saved.status === 'active';
      if (company.created_by === o.uid) return true;
      const stores = await o.db.from('shopify_connections').select('id').eq('company_entity_id', o.company.id).eq('is_active', true).limit(1);
      return !stores.error && !(stores.data || []).length;
    }

    const refused = () => (_why === 'not_owner' ? 'Setup is for the workspace owner.'
      : _why === 'off' ? 'Guided setup is not switched on for this workspace.'
      : 'Setup could not be opened. Refresh to try again.');

    /** Put the conversation on screen. `arrived`: SILO opened it, not a press. */
    async function open({ arrived = false, returned = false } = {}) {
      if (_why) { o.status(refused(), _why === 'unread' ? 'neg' : 'warn', 8000); return false; }
      o.open(arrived);
      if (!arrived) host.focus({ preventScroll: true });
      if (_talk) {
        // Back from a question or from Today: what they had typed and not
        // saved is still in the fields, and stays there.
        void _talk.refresh({ keep: true, reopened: true });
        return true;
      }
      if (!_opening) _opening = begin(returned).finally(() => { _opening = null; });
      return _opening;
    }

    async function begin(returned) {
      const talk = window.SiloOnboarding.create({
        db: o.db, cfg: o.cfg, uid: o.uid, email: o.email, company: o.company, setStatus: o.status, note: false,
        returnTo: window.SiloCanvasHome.SETUP,
        shown: o.showing,
        words: {
          resumes: 'It resumes on this step: press Continue setup on Today, or ask me to continue setup.',
          finished: 'Set up. Nothing here is marked complete that I have not verified.',
          questions: 'What do you want to know first? Ask below, and I answer from your own records.',
          anyTime: 'Any time. Ask below whenever something does not look right.',
        },
        ask: o.focusAsk,
        openDashboard: o.openBoard,
        onProgress: (p, session) => { count.textContent = p.done + ' / ' + p.total; drawRow(session); },
        onStop: (why) => {
          _why = why === 'not_owner' ? 'not_owner' : 'unread';
          _talk = null;
          drawRow();
          o.status(refused(), 'warn', 10000);
          if (o.showing()) o.home();
        },
      });
      body.textContent = '';
      body.append(talk.root);
      const ok = await talk.open({ returned });
      if (_why) return false;
      if (ok || talk.session()) _talk = talk;
      else {
        // Its own message is already up. The next press starts again.
        body.textContent = '';
        body.append(make('p', 'tc-muted', 'Opening your setup…'));
        if (o.showing()) o.home();
      }
      return !!_talk;
    }

    /** Once, as the page opens. */
    async function start() {
      const url = new URL(window.location.href);
      const asked = url.searchParams.has('setup');
      const returned = url.searchParams.has('returned');
      if (asked) {
        // Said once: a reload comes back to wherever they are by then.
        url.searchParams.delete('setup');
        url.searchParams.delete('returned');
        window.history.replaceState(null, '', url);
        o.open(false);
      }
      const mine = asked ? o.latest() : null;
      let company = null;
      try { company = await read(); } catch (e) { _why = 'unread'; }
      if (asked) {
        if (!mine()) return;
        if (!_why) await open({ arrived: true, returned });
        else { if (o.showing()) o.home(); o.status(refused(), _why === 'unread' ? 'neg' : 'warn', 8000); }
        return;
      }
      if (!company) return;
      let go = false;
      try { go = await shouldStart(company); } catch (e) { go = false; }
      if (go && !o.busy()) await open({ arrived: true });
    }

    return {
      host, row, start, open,
      /** "Continue setup", typed. False: not that, or not a workspace with it. */
      command: (q) => {
        if (!_on || !ASKED.test(String(q || '').trim())) return false;
        void open();
        return true;
      },
      /** A question asked over the conversation goes back to it. */
      unfinished: () => !!_talk && _talk.session()?.status !== 'finished',
      /** What is on screen, for a question asked over it. */
      describe: () => {
        const said = Array.from(body.querySelectorAll('.ac-msg--assistant .ac-bubble')).map((n) => n.textContent).filter(Boolean);
        return 'On screen: guided setup of this workspace. SILO last said: ' + (said[said.length - 1] || '').slice(0, 600);
      },
    };
  }

  window.SiloCanvasSetup = { create };
})();
