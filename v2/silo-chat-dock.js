/* Mount Ask SILO's own surface inside a signed-in Today workspace. No iframe,
   new conversation engine, tool grants, or different write path. */
(function (global) {
  'use strict';
  const loaded = new Map();
  const scripts = [
    ['SiloReportParams', '../v3/js/report-params.js?v=20261014d'],
    ['SiloReportBuilder', '../v3/js/report-builder.js?v=20261201report'],
    ['SiloReportDateFreeze', '../pages/report-date-freeze.js?v=20261014d'],
    ['marked', 'https://cdn.jsdelivr.net/npm/marked@12/marked.min.js'],
    ['DOMPurify', 'https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.min.js'],
    ['SiloMcpConnect', 'mcp-connect.js'],
    ['SiloEvidenceCard', 'evidence-card.js'],
    ['SiloChatWorkspace', 'silo-chat-workspace.js'],
  ];
  function asset(url, style) {
    if (loaded.has(url)) return loaded.get(url);
    const p = new Promise((resolve, reject) => {
      const node = document.createElement(style ? 'link' : 'script');
      if (style) { node.rel = 'stylesheet'; node.href = url; }
      else node.src = url;
      node.onload = resolve;
      node.onerror = () => { node.remove(); reject(new Error('An Ask SILO asset could not load.')); };
      document.head.appendChild(node);
    }).catch(error => { loaded.delete(url); throw error; });
    loaded.set(url, p);
    return p;
  }
  async function open(host, options) {
    const response = await fetch('/v2/silo-chat.html', { credentials: 'same-origin', redirect: 'error' });
    if (!response.ok) throw new Error('Ask SILO could not load.');
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const main = page.querySelector('#silo-app > .silo-main');
    const modalIds = ['notesBackdrop', 'savedBackdrop', 'historyBackdrop', 'mcpBackdrop', 'saveDialogBackdrop'];
    const modals = modalIds.map(id => page.getElementById(id));
    if (!main || modals.some(node => !node)) throw new Error('Ask SILO returned an incomplete workspace.');
    const section = document.createElement('div');
    section.className = 'silo-ask-dock-body';
    const content = document.createElement('section');
    content.className = 'silo-ask-dock-main';
    content.setAttribute('aria-label', 'Ask SILO conversation');
    content.append(...main.childNodes);
    content.querySelector('#status').id = 'askDockStatus';
    content.querySelector('#creditPill')?.remove();
    const title = content.querySelector('.bcn-header h1');
    if (title) {
      const heading = document.createElement('h2');
      heading.className = 'bcn-header-title';
      heading.textContent = title.textContent;
      title.previousElementSibling?.remove();
      title.replaceWith(heading);
    }
    section.append(content, ...modals);
    await Promise.all(['evidence-card.css', 'silo-chat-workspace.css'].map(url => asset(url, true)));
    for (const [name, url] of scripts) if (!global[name]) await asset(url, false);
    host.appendChild(section);
    try {
      return await global.SiloChatWorkspace.mount(section, { ...options, hosted: true });
    } catch (error) {
      section.remove();
      throw error;
    }
  }

  global.SiloChatDock = { open };
})(window);
