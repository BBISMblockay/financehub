/* Workspace module catalog — menu discovery preferences. Database RLS is the write boundary. */
(async function () {
  'use strict';
  const cfg = window.__SILO_CONFIG__ || {}, nav = window.SiloNav;
  const $ = id => document.getElementById(id);
  const status = (text, kind = 'info') => {
    $('status').textContent = text;
    $('status').className = `bcn-status bcn-status--${kind}`;
    $('status').hidden = false;
  };
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) { status('Missing Supabase config', 'neg'); return; }
  const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
  const check = result => { if (result.error) throw new Error(result.error.message); return result.data; };

  const MODULE_COPY = {
    marketing: {
      desc: 'Campaigns, ads, and search',
    },
    finance: {
      desc: 'Books, customers, and requests',
    },
    purchasing_inventory: {
      desc: 'Buy, stock, and catalog',
    },
    planning: {
      desc: 'Calendar, plans, and tasks',
    },
  };

  let company, canEdit = false, available = false, busy = false;
  const controls = [];
  const cards = new Map();

  const lock = () => controls.forEach(input => { input.disabled = busy || !available || !canEdit; });

  function paintSummary(visibility) {
    for (const module of nav.MODULES) {
      const on = visibility[module.id] !== false;
      const card = cards.get(module.id);
      if (!card) continue;
      card.classList.toggle('is-off', !on);
    }
    const on = nav.MODULES.filter((m) => visibility[m.id] !== false).length;
    const count = $('module-count');
    if (count) count.textContent = `${on} of ${nav.MODULES.length} on`;
  }

  // ensureActiveCompany can fall back to cache on network errors. The fresh
  // profile read below must succeed as well before this page offers a write.
  async function current() {
    const co = await cfg.ensureActiveCompany(db);
    const user = check(await db.auth.getUser())?.user;
    if (!user || !co?.id || co._staleReconcile) throw new Error('Workspace unavailable. Reload settings to try again.');
    const profile = check(await db.from('profiles').select('active_company_id').eq('id', user.id).single());
    if (profile?.active_company_id !== co.id || (company && co.id !== company.id)) {
      throw new Error('Workspace changed. Reload this page before changing modules.');
    }
    return { co, user };
  }

  async function load() {
    available = false; canEdit = false; lock();
    const { co, user } = await current();
    company = co;
    $('module-company').textContent = co.title || 'Workspace';
    const perm = $('module-permission');
    const membership = check(await db.from('entity_memberships').select('role')
      .eq('entity_id', co.id).eq('user_id', user.id).maybeSingle());
    if (!membership) throw new Error('Workspace membership required.');
    canEdit = ['owner_admin', 'admin'].includes(membership.role);
    const visibility = await nav.loadModuleVisibility(db, co, true);
    if (!visibility) throw new Error('Module settings could not be loaded. Reload settings to try again.');
    await current();
    controls.forEach(input => { input.checked = visibility[input.value] !== false; });
    paintSummary(visibility);
    perm.textContent = canEdit ? 'Can edit' : 'View only';
    perm.className = `bcn-pill ${canEdit ? 'bcn-pill--accent' : ''}`.trim();
    perm.hidden = false;
    available = true; lock();
  }

  for (const module of nav.MODULES) {
    const copy = MODULE_COPY[module.id] || { desc: '' };
    const article = document.createElement('article');
    article.className = 'sm-module';
    article.dataset.moduleId = module.id;

    const body = document.createElement('div');
    body.className = 'sm-module-body';
    const title = document.createElement('h3');
    title.className = 'sm-module-title';
    title.textContent = module.label;

    const desc = document.createElement('p');
    desc.className = 'sm-module-desc';
    desc.textContent = copy.desc;

    body.append(title, desc);

    const toggle = document.createElement('label');
    toggle.className = 'sm-module-toggle';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = module.id;
    input.disabled = true;
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', module.label);
    const switchEl = document.createElement('span');
    switchEl.className = 'sm-switch';
    switchEl.setAttribute('aria-hidden', 'true');
    toggle.append(input, switchEl);

    article.append(body, toggle);
    $('module-controls').append(article);
    cards.set(module.id, article);
    controls.push(input);

    input.addEventListener('change', async () => {
      if (busy || !available || !canEdit) return;
      busy = true; lock();
      try {
        await current();
        const row = check(await db.from('workspace_module_visibility').upsert({
          company_entity_id: company.id, module_id: module.id, visible: input.checked,
        }, { onConflict: 'company_entity_id,module_id' }).select('company_entity_id,module_id,visible').single());
        if (row?.company_entity_id !== company.id || row?.module_id !== module.id || row?.visible !== input.checked) {
          throw new Error('Save was not confirmed.');
        }
        await load();
        window.dispatchEvent(new Event('silo:modules:changed'));
        status(`${module.label} saved.`, 'pos');
      } catch (error) {
        available = false;
        status(`${error.message} Reload settings to confirm the saved state before retrying.`, 'neg');
      } finally { busy = false; lock(); }
    });
  }

  $('module-reload').addEventListener('click', async () => {
    if (busy) return;
    busy = true; lock();
    try {
      await load();
      window.dispatchEvent(new Event('silo:modules:changed'));
      status('Module settings loaded.');
    } catch (error) { status(error.message, 'neg'); }
    finally { busy = false; lock(); }
  });

  try {
    const session = check(await db.auth.getSession())?.session;
    if (!session) { window.location.href = '/pages/login.html?next=' + encodeURIComponent(location.pathname); return; }
    const { co, user } = await current(); company = co;
    window.SiloChrome.mount({ appEl: '#silo-app', active: 'settings/modules',
      user: { email: user.email || '' }, crumbs: ['Settings', 'Silo Modules'], supabaseClient: db });
    await load();
  } catch (error) { status(error.message, 'neg'); }
})();
