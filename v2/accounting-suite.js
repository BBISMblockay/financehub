/* Accounting workspace tab strip. Cross-page links live here; sidebar mirrors them. */
(function () {
  'use strict';
  // A destination the active workspace's billing rail hides is not in the
  // strip or its dropdown. Today that is Invoicing on any workspace not known
  // to be billed through Stripe: it settles payments to the merchant's own
  // Stripe, which an App Store app may not offer (requirements 1.1.2, 1.1.7).
  // The strip is redrawn when the rail answers; the page refuses on its own.
  const pages = () => (window.SiloNav?.ACCOUNTING_PAGES || [])
    .filter(([id]) => !window.SiloNav?.railHides?.(id));
  function contains(active) { return (window.SiloNav?.ACCOUNTING_PAGES || []).some(([id]) => id === active); }

  const ICONS = {
    'finance/accounting-home': '<path d="M3 10 12 3l9 7v11h-6v-7H9v7H3z"/>',
    'finance/month-end': '<rect x="3" y="5" width="18" height="16" rx="1"/><path d="M7 3v4M17 3v4M3 11h18m-14 5 3 3 6-6"/>',
    'finance/invoicing': '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
    'finance/card-coding': '<path d="M4 4h16v16H4z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>',
    'finance/accounting-export': '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><line x1="12" y1="7" x2="12" y2="15"/><path d="M14.5 9H11a1.8 1.8 0 0 0 0 3.5h2a1.8 1.8 0 0 1 0 3.5H9.5"/>',
    'finance/qbo-reports': '<line x1="3" y1="21" x2="21" y2="21"/><rect x="5" y="11" width="4" height="10"/><rect x="11" y="6" width="4" height="15"/><rect x="17" y="14" width="4" height="7"/>',
    'finance/qbo-sync': '<path d="M20 11A8 8 0 0 0 6.3 6.3L4 8.5"/><polyline points="4 4 4 9 9 9"/><path d="M4 13a8 8 0 0 0 13.7 4.7L20 15.5"/><polyline points="20 20 20 15 15 15"/>',
    'finance/schedules': '<rect x="3" y="4" width="18" height="17" rx="1"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="16" y1="2" x2="16" y2="6"/><path d="M12 12v3l2 1.5"/>',
    'finance/fixed-assets': '<path d="M3 8l9-4 9 4-9 4-9-4z"/><path d="M3 12l9 4 9-4"/><path d="M3 16l9 4 9-4"/>',
    'finance/books': '<path d="M3 5.5A2.5 2.5 0 0 1 5.5 3H11v16H5.5A2.5 2.5 0 0 0 3 21.5z"/><path d="M21 5.5A2.5 2.5 0 0 0 18.5 3H13v16h5.5a2.5 2.5 0 0 1 2.5 2.5z"/>',
    'finance/cash-forecast': '<path d="M3 17l5-5 4 3 6-7"/><polyline points="14 8 18 8 18 12"/><line x1="3" y1="21" x2="21" y2="21"/>',
    'finance/product-margin': '<path d="M4 20 20 4"/><circle cx="7.5" cy="7.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/>',
  };
  const FALLBACK = '<path d="M14 3H6v18h12V7z"/><polyline points="14 3 14 7 18 7"/>';
  const svg = (id) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"'
    + ' stroke-linecap="round" stroke-linejoin="round" width="15" height="15" aria-hidden="true" focusable="false">'
    + (ICONS[id] || FALLBACK) + '</svg>';

  const FRIENDLY_TITLE = {
    'finance/card-coding': 'Bank activity',
    'finance/invoicing': 'Invoices',
    'finance/accounting-export': 'Shopify journal',
    'finance/qbo-reports': 'Financial reports',
  };

  const SHOPIFY_JOURNAL_HINT = 'In your SILO books already — post to QuickBooks by period.';

  const PAGE_HELP = {
    'finance/books': { subtitle: 'Opening balances, chart of accounts, and book settings.' },
    'finance/card-coding': { subtitle: 'Categorize bank and card activity for this period.' },
    'finance/accounting-export': { subtitle: SHOPIFY_JOURNAL_HINT },
    'finance/invoicing': { subtitle: 'Create invoices and see what customers owe.' },
    'finance/qbo-reports': { subtitle: 'Run financial reports from your connected books.' },
    'finance/qbo-sync': { subtitle: 'Send SILO entries to QuickBooks and see what is still out.' },
    'finance/schedules': { subtitle: 'Recurring entries and amortization over time.' },
    'finance/fixed-assets': { subtitle: 'Track capital assets and depreciation.' },
    'finance/cash-forecast': { subtitle: 'See cash ahead from history and what is planned.' },
  };

  function removeInsetBand(main) {
    const band = main?.querySelector?.('[data-accounting-close]');
    if (band?.remove) band.remove();
  }

  function applyPageHelp(main, active) {
    const help = PAGE_HELP[active];
    if (!help) return;
    const intro = typeof document.getElementById === 'function'
      ? document.getElementById('booksIntro') : null;
    if (intro && active === 'finance/books') { intro.textContent = help.subtitle; return; }
    const header = main.querySelector && main.querySelector('.bcn-header');
    if (!header || typeof header.querySelector !== 'function') return;
    let sub = header.querySelector('[data-accounting-sub]')
      || header.querySelector('.bcn-header-sub');
    if (!sub) {
      sub = document.createElement('p');
      sub.className = 'bcn-header-sub';
      const title = header.querySelector('.bcn-header-title');
      if (title) title.after(sub);
      else header.querySelector(':scope > div')?.append(sub);
    }
    sub.dataset.accountingSub = '';
    sub.textContent = help.subtitle;
  }

  function refreshNav(main, nav, active) {
    removeInsetBand(main);
    const linkNodes = nav?.querySelectorAll?.('a');
    if (linkNodes) {
      for (const link of linkNodes) {
        const href = link.getAttribute?.('href') || link.href || '';
        const id = pages().find(([, , path]) => href.split('#')[0] === `/v2/${path}`)?.[0];
        if (id === active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      }
    }
    // The disclosure's own label is the page inside it, so a remount onto a
    // different tab has to relabel it or the strip says "More" while a page
    // from inside it is open.
    labelMore(nav?.querySelector?.('[data-accounting-more]'), active);
    applyPageHelp(main, active);
  }

  // The five places the close actually happens stay visible; the periodic and
  // reference pages sit under a "More" tab with a dropdown (Blake,
  // 2026-11-16: "finance had a 'more drop down' then it went away, lets bring
  // that back as menu tab with dropdown to these 'more items'"). It is the
  // grouping the strip carried until 2026-11-13, when it was flattened into
  // one sideways-scrolling row of nine -- which is what pushed the last tabs
  // off the edge of a phone with no affordance that anything was there.
  //
  // Books & setup is not in the dropdown: it keeps its own place at the far
  // right, because it is where you go once rather than where you work.
  const PRIMARY = [
    'finance/accounting-home',
    'finance/card-coding',
    'finance/invoicing',
    'finance/qbo-reports',
    'finance/month-end',
    // Margin is primary rather than a dropdown entry: it is a headline number,
    // not a reference page, and a tab added to ACCOUNTING_PAGES without this
    // line lands in "More" where nobody looks.
    'finance/product-margin',
  ];
  // Anything added to ACCOUNTING_PAGES later lands in the dropdown rather
  // than disappearing: secondary is "not primary and not Books & setup", not
  // a second hand-kept list.
  const secondaryPages = () => pages().filter(([id]) => !PRIMARY.includes(id) && id !== 'finance/books');

  // The disclosure says which page is open when that page is one of its own,
  // so the strip never reads "More" while you are standing inside it.
  function labelMore(more, active, summaryEl) {
    const summary = summaryEl || more?.querySelector?.('summary');
    if (!summary) return;
    const selected = secondaryPages().find(([id]) => id === active);
    summary.textContent = selected ? (FRIENDLY_TITLE[selected[0]] || selected[1]) : 'More';
    if (selected) more.dataset.current = 'true';
    else delete more.dataset.current;
  }

  function buildNav(active) {
    const nav = document.createElement('nav');
    nav.className = 'accounting-suite';
    nav.dataset.accountingSuite = '';
    nav.setAttribute('aria-label', 'Accounting workspace');
    const links = document.createElement('div');
    links.className = 'accounting-suite-links';
    const makeLink = ([id, title, path]) => {
      const link = document.createElement('a');
      link.href = `/v2/${path}` + (id === 'finance/books' ? '#setup' : '');
      const display = FRIENDLY_TITLE[id] || title;
      link.dataset.label = display;
      if (id === 'finance/accounting-export') link.dataset.accountingHint = SHOPIFY_JOURNAL_HINT;
      link.title = link.dataset.accountingHint || display;
      link.innerHTML = svg(id);
      const text = document.createElement('span');
      text.className = 'accounting-suite-text';
      text.textContent = display;
      link.append(text);
      if (id === active) link.setAttribute('aria-current', 'page');
      return link;
    };
    for (const id of PRIMARY) {
      const item = pages().find(([key]) => key === id);
      if (item) links.append(makeLink(item));
    }
    nav.append(links);

    const secondary = secondaryPages();
    if (secondary.length) {
      const more = document.createElement('details');
      more.className = 'accounting-suite-more';
      more.dataset.accountingMore = '';
      const summary = document.createElement('summary');
      summary.textContent = 'More';
      summary.setAttribute('aria-label', 'More accounting pages');
      const menu = document.createElement('div');
      menu.className = 'accounting-suite-menu';
      for (const item of secondary) menu.append(makeLink(item));
      more.append(summary, menu);
      // A native disclosure holding ordinary links: no custom menu keyboard
      // model to get wrong, and every destination is still a real href.
      more.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { more.open = false; summary.focus?.(); }
      });
      document.addEventListener?.('click', (event) => {
        if (more.open && !more.contains?.(event.target)) more.open = false;
      });
      nav.append(more);
      labelMore(more, active, summary);
    }

    const setup = pages().find(([id]) => id === 'finance/books');
    if (setup) { const link = makeLink(setup); link.className = 'accounting-suite-setup'; nav.append(link); }
    return nav;
  }

  // The strip scrolls sideways, so on a narrow screen the current tab can sit
  // off the left edge. Bring it into view without moving the page itself.
  function revealCurrent(nav) {
    if (!nav || typeof nav.querySelector !== 'function') return;
    const current = nav.querySelector('[aria-current="page"]');
    if (!current || typeof current.offsetLeft !== 'number') return;
    for (const box of [nav, nav.firstElementChild]) {
      if (box && box.scrollWidth > box.clientWidth + 1) box.scrollLeft = Math.max(0, current.offsetLeft - 24);
    }
  }

  function mount(main, active) {
    if (!contains(active) || !main) return;
    mounted = { main, active };
    removeInsetBand(main);
    main.querySelector?.('[data-accounting-context]')?.remove?.();
    const existing = main.querySelector?.('[data-accounting-suite]');
    if (existing) {
      refreshNav(main, existing, active);
      revealCurrent(existing);
      return;
    }
    const nav = buildNav(active);
    const anchor = main.firstElementChild;
    if (anchor && typeof anchor.after === 'function') anchor.after(nav);
    applyPageHelp(main, active);
    revealCurrent(nav);
  }

  let mounted = null;
  // The rail answers after the strip is drawn. Redraw only when that changed
  // which tabs there are, so an ordinary load does not move anything.
  window.addEventListener?.('silo:billing-rail', () => {
    const old = mounted?.main.querySelector('[data-accounting-suite]');
    if (!old) return;
    if (pages().length === old.querySelectorAll('a').length) return;
    const focused = old.contains(document.activeElement) ? document.activeElement : null;
    const nav = buildNav(mounted.active);
    const more = nav.querySelector('[data-accounting-more]');
    if (more) more.open = !!old.querySelector('[data-accounting-more]')?.open;
    old.replaceWith(nav);
    revealCurrent(nav);
    // Keep someone's place on the strip when it is redrawn under them.
    if (focused) {
      const same = focused.tagName === 'A'
        ? [...nav.querySelectorAll('a')].find((a) => a.href === focused.href) : nav.querySelector('summary');
      same?.focus({ preventScroll: true });
    }
  });

  window.SiloAccounting = { contains, mount };
})();
