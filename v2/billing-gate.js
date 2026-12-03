/* ========================================================================
   SILO pay gate — the trial banner and the lock.

   Loaded as a module by silo-chrome.js, which hands it the page it is
   mounted on and nothing else. Every rule about who must pay lives in
   billing_entitlement() (20261129213000); this file draws what that one
   answer says and decides nothing of its own:

     trialing      banner with the days left, and a modal in the last two days
     payment_issue banner: Stripe is retrying a renewal, nothing is blocked
     locked        a wall over the page, with the way to pay on it
     anything else nothing at all

   Three deliberate properties:

   1. IT FAILS OPEN. A failed RPC, a blocked module, an old cached chrome --
      any of these leave the page exactly as it was. A pay wall is a
      commercial rule, not a permission: RLS is untouched and is still what
      protects data, so the worst case here is an unpaid workspace that keeps
      working until the next load, not a paying one that cannot.

   2. THE WAY TO PAY IS NEVER WALLED. Billing, the workspace picker and
      onboarding stay open while locked, or the lock would be a lost
      customer rather than a nudge.

   3. IT RE-READS ON RETURN. The answer is read once per mount plus once when
      a backgrounded tab is shown again, so paying in another tab clears the
      wall without a reload.
   ======================================================================== */

// Pages that must work while a workspace is locked: the way to pay, the way
// to switch workspace, and the way to finish signing up.
const OPEN_WHILE_LOCKED = new Set([
  'billing.html',
  'company-picker.html',
  'company-onboarding.html',
  // The guided setup conversation. Onboarding is never walled: a workspace
  // whose trial lapsed mid-setup has to be able to finish setting up, and the
  // page's own billing step is what sends somebody to Billing deliberately.
  'onboarding.html',
  'launch-calendar-guide.html',
]);

const MODAL_FROM_DAYS = 2;        // the last two days of a trial get a modal
const DISMISS_KEY = 'silo:trial:modal-dismissed';

// `inert` on the app is a SHARED lock: silo-chrome.js also sets it behind its
// "workspace changed in another tab" notice, to stop a page loaded for the old
// workspace being used. This marker records that the attribute is OURS, so
// clearing a billing lock can never hand keyboard and screen-reader focus back
// to a page the chrome deliberately froze.
const OWN_INERT = 'data-silo-lock-inert';

// The chrome's workspace-changed notice. While it is up the page is SUPERSEDED:
// it was built for a workspace that is no longer active, so it stays frozen and
// this gate draws nothing over it, whichever of the two locks went up first.
const SUPERSEDED = '.silo-company-changed';
function superseded() { return !!document.querySelector(SUPERSEDED); }

// Both overlays here sit BELOW that notice (which is z-index 10000), so if the
// two ever coexist for a moment — the entitlement read can land before the
// chrome's own reconciliation does — the one telling them to reload is the one
// they can act on. The next pass takes ours down.

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function node(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function pageName() {
  const parts = (window.location.pathname || '').split('/');
  // Empty for a directory URL, which is no SILO page and so matches nothing in
  // the open list. (A bare 'index.html' default would also read as a link to a
  // file that does not exist here -- internal-links-resolve checks for that.)
  return parts[parts.length - 1] || '';
}

function billingHref() {
  // Sibling of every page that mounts the chrome, so a relative link is right
  // whether the page sits at /v2/ or is served from a subpath.
  return 'billing.html';
}

function dayStamp() {
  return new Date().toISOString().slice(0, 10);
}

// localStorage is a convenience here: a blocked or full store means the modal
// shows again, which is the safe direction for a trial about to end.
function modalDismissedToday() {
  try { return localStorage.getItem(DISMISS_KEY) === dayStamp(); }
  catch (_) { return false; }
}
function rememberModalDismissed() {
  try { localStorage.setItem(DISMISS_KEY, dayStamp()); } catch (_) { /* fine */ }
}

function daysText(days) {
  if (days == null) return 'Your trial is ending';
  if (days <= 0) return 'Your trial ends today';
  return `${days} day${days === 1 ? '' : 's'} left in your trial`;
}

function renderBanner(host, ent) {
  host.querySelector('[data-silo-trial-banner]')?.remove();
  const issue = ent.state === 'payment_issue';
  // On the Shopify rail a trial means Shopify already holds an approved charge,
  // so there is no card to add and nothing for the merchant to do: the banner
  // says what happens next instead of asking for something.
  const shopify = ent.source === 'shopify';
  const text = issue
    ? 'A payment did not go through. Update the card on file to keep SILO running.'
    : shopify
    ? `${daysText(ent.days_left)}. Shopify starts billing your plan when it ends.`
    : `${daysText(ent.days_left)}. Add a card to keep your workspace after it ends.`;
  const banner = node(`
    <div data-silo-trial-banner role="status"
         style="display:flex; align-items:center; gap:12px; flex-wrap:wrap;
                padding:10px 16px; background:var(--bcn-band, #11151a);">
      <span class="${issue ? 'bcn-pill bcn-pill--neg' : 'bcn-pill bcn-pill--accent'}">
        ${issue ? 'Payment' : 'Trial'}
      </span>
      <span style="font-size:13px; color:var(--bcn-band-ink-2); flex:1 1 320px;">${esc(text)}</span>
      <a class="bcn-btn bcn-btn--primary" href="${billingHref()}">
        ${issue ? 'Update payment' : shopify ? 'View plan' : 'Subscribe'}
      </a>
    </div>`);
  const utility = host.querySelector('.silo-utility');
  if (utility && utility.parentNode === host) utility.insertAdjacentElement('afterend', banner);
  else host.prepend(banner);
}

function renderModal(ent) {
  if (document.querySelector('[data-silo-trial-modal]')) return;
  const modal = node(`
    <div data-silo-trial-modal role="alertdialog" aria-modal="true" aria-labelledby="siloTrialTitle"
         style="position:fixed; inset:0; z-index:9998; display:flex; align-items:center;
                justify-content:center; padding:16px; background:rgba(15,17,23,.55);">
      <div class="bcn-card" style="max-width:420px; width:100%;">
        <div class="bcn-card-body">
          <div id="siloTrialTitle" style="font-weight:650; font-size:15px; margin-bottom:8px;">
            ${esc(daysText(ent.days_left))}
          </div>
          <p style="margin:0 0 14px; font-size:13px; color:var(--bcn-ink-2); line-height:1.5;">
            Add a card now and nothing changes when the trial ends. Your data, settings and
            connections stay exactly as they are either way.
          </p>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <a class="bcn-btn bcn-btn--primary" href="${billingHref()}">Go to Billing</a>
            <button type="button" class="bcn-btn bcn-btn--ghost"
                    data-silo-action="trial-later">Not now</button>
          </div>
        </div>
      </div>
    </div>`);
  modal.querySelector('[data-silo-action="trial-later"]').addEventListener('click', () => {
    rememberModalDismissed();
    modal.remove();
  });
  document.body.appendChild(modal);
  modal.querySelector('[data-silo-action="trial-later"]').focus();
}

function renderLock(appEl, ent) {
  if (document.querySelector('[data-silo-billing-lock]')) return;
  // A workspace billed through Shopify has no trial of SILO's to end and no
  // Stripe to subscribe in: Shopify runs the charge, so the wall says what is
  // true for that rail and sends them to the Billing tab, which carries the
  // one button to Shopify's plan page. Wording, not a second mechanism -- the
  // state and the lock are the same for both rails.
  const shopify = ent?.source === 'shopify';
  const title = shopify
    ? (ent?.subscription_status === 'FROZEN'
        ? 'Your Shopify charge is paused'
        : 'Choose a plan to open this workspace')
    : 'Your trial has ended';
  const body = shopify
    ? 'SILO is billed through Shopify for this workspace. Approve a plan in Shopify to open it again — '
      + 'nothing has been deleted and nothing has stopped syncing.'
    : 'Subscribe to open this workspace again. Nothing has been deleted and nothing has '
      + 'stopped syncing — everything is waiting where you left it.';
  const lock = node(`
    <div data-silo-billing-lock role="alertdialog" aria-modal="true" aria-labelledby="siloLockTitle"
         style="position:fixed; inset:0; z-index:9999; display:flex; align-items:center;
                justify-content:center; padding:16px; background:rgba(15,17,23,.72);">
      <div class="bcn-card" style="max-width:440px; width:100%;">
        <div class="bcn-card-body">
          <div id="siloLockTitle" style="font-weight:650; font-size:15px; margin-bottom:8px;">
            ${esc(title)}
          </div>
          <p style="margin:0 0 14px; font-size:13px; color:var(--bcn-ink-2); line-height:1.5;">
            ${esc(body)}
          </p>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <a class="bcn-btn bcn-btn--primary" href="${billingHref()}">Go to Billing</a>
            <a class="bcn-btn bcn-btn--ghost" href="company-picker.html">Switch workspace</a>
          </div>
        </div>
      </div>
    </div>`);
  // inert keeps keyboard focus and screen readers off the page underneath,
  // not just the mouse — the same thing the workspace-changed notice does.
  // Claimed only if nobody else holds it, and marked as ours either way so
  // clear() knows whether it may let go.
  if (appEl && !appEl.hasAttribute('inert')) {
    appEl.setAttribute('inert', '');
    appEl.setAttribute(OWN_INERT, '');
  }
  document.body.appendChild(lock);
  lock.querySelector('a').focus();
}

function clear(appEl) {
  document.querySelector('[data-silo-billing-lock]')?.remove();
  document.querySelector('[data-silo-trial-modal]')?.remove();
  appEl?.querySelector('[data-silo-trial-banner]')?.remove();
  // Only ours to release, and only while nothing else needs the page frozen.
  // Both orders matter: the chrome may have set `inert` before this gate (so
  // the marker is absent) or put its notice up over a billing wall that had
  // already set it (so the marker is present but the page must stay frozen).
  if (appEl?.hasAttribute(OWN_INERT)) {
    appEl.removeAttribute(OWN_INERT);
    if (!superseded()) appEl.removeAttribute('inert');
  }
}

async function read(db) {
  const { data, error } = await db.rpc('billing_entitlement');
  if (error) throw error;
  // The RPC returns a single jsonb value; PostgREST may hand it back bare.
  return Array.isArray(data) ? data[0] : data;
}

export async function applyBillingGate({ db, appEl } = {}) {
  if (!db || !appEl) return;
  const main = appEl.querySelector('.silo-main') || appEl;

  async function pass() {
    // A page the chrome has superseded is not a billing surface any more: the
    // entitlement answer belongs to whichever workspace is now active, not to
    // the one this page was built for. Take our own drawing down, leave the
    // notice as the only thing on screen, and leave the page frozen.
    if (superseded()) { clear(appEl); return; }

    // Fails open, by design — and a failure has to UNDO a wall drawn by an
    // earlier pass, not just decline to draw one. Someone who was locked,
    // paid in another tab and came back while the RPC is briefly failing must
    // not be left staring at a stale wall until they reload.
    let ent;
    try { ent = await read(db); } catch (_) { clear(appEl); return; }
    if (!ent || typeof ent !== 'object') { clear(appEl); return; }

    const state = ent.state;
    if (state === 'locked' && !OPEN_WHILE_LOCKED.has(pageName())) {
      clear(appEl);
      renderLock(appEl, ent);
      return;
    }
    // Paid, exempt, unknown, or locked on a page that must stay open.
    if (state !== 'trialing' && state !== 'payment_issue') { clear(appEl); return; }

    clear(appEl);
    renderBanner(main, ent);
    // No modal on the Shopify rail: its trial ends into a charge Shopify is
    // already holding, so interrupting someone to ask for a card they have
    // not got is worse than saying nothing.
    if (state === 'trialing' && ent.source !== 'shopify'
        && ent.days_left != null && ent.days_left <= MODAL_FROM_DAYS
        && !modalDismissedToday()) {
      renderModal(ent);
    }
  }

  await pass();
  // Paying in another tab should clear the wall here without a reload.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pass();
  });
}

export default applyBillingGate;
