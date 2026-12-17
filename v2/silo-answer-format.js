/* Shared answer formatting for Ask SILO and Beacon. A model answer is
   untrusted. Keep links and useful markup but never fetch resources on render. */
(function (global) {
  'use strict';
  const PURIFY = {
    FORBID_TAGS: ['img', 'style', 'svg', 'math', 'video', 'audio', 'picture', 'source', 'iframe', 'object', 'embed', 'form', 'input', 'button'],
    FORBID_ATTR: ['style', 'src', 'srcset', 'background', 'poster', 'ping'],
  };
  let configured = null;
  let pending = null;

  function markdown(text) {
    const marked = global.marked, purifier = global.DOMPurify;
    if (!marked?.parse || !purifier?.sanitize) return null;
    try {
      if (configured !== marked && marked.use) {
        // An approximation like "~$24K" is not a strikethrough.
        marked.use({ tokenizer: { del: () => undefined } });
        configured = marked;
      }
      return purifier.sanitize(marked.parse(String(text ?? '')), PURIFY);
    } catch { return null; }
  }

  function loadScript(src) {
    return new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.onload = tag.onerror = resolve;
      document.head.append(tag);
    });
  }

  function prepare() {
    if (!pending) pending = Promise.all([
      global.marked?.parse || loadScript('https://cdn.jsdelivr.net/npm/marked@12/marked.min.js'),
      global.DOMPurify?.sanitize || loadScript('https://cdn.jsdelivr.net/npm/dompurify@3/dist/purify.min.js'),
    ]);
    return pending;
  }

  function fill(node, text) {
    const html = markdown(text);
    if (html === null) { node.textContent = String(text ?? ''); return; }
    node.innerHTML = html;
    node.classList.add('tc-answer--markdown');
  }

  global.SiloAnswerFormat = { markdown, prepare, fill };
})(window);
