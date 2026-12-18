import { mountPaymentRequest } from './payment-request2.js?v=beacon-inline';

// Read only the versioned, same-origin form markup. Never import the page's
// shell, scripts, header, or navigation. The actual controller runs here.
async function requestControls(doc) {
  const url = new URL('/v2/purchase_request2.html?v=beacon-inline', doc.location.origin);
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'force-cache' });
  if (!response.ok) throw Error('Payment request controls could not load. Return to the canvas and retry.');
  const source = new doc.defaultView.DOMParser().parseFromString(await response.text(), 'text/html');
  const content = doc.createDocumentFragment();
  for (const id of ['status', 'signedOut', 'app', 'success']) {
    const part = source.querySelector('.pr2-page > #' + id);
    if (!part || part.querySelector('script, iframe, object, embed')) throw Error('Payment request controls are unavailable. Reload and retry.');
    for (const anchor of part.querySelectorAll('a')) {
      // Inline document preview and receipt do not jump into another page.
      if (!['openDocument'].includes(anchor.id)) anchor.remove();
    }
    content.append(doc.importNode(part, true));
  }
  return content;
}

export function openPaymentWorkspace(root, options) {
  const doc = root.ownerDocument;
  const panel = doc.createElement('section');
  panel.className = 'pr2-page beacon-payment-workspace';
  panel.dataset.requestStage = 'intake';
  panel.setAttribute('aria-label', 'Payment request workspace');
  const heading = doc.createElement('h2');
  heading.textContent = 'Prepare a payment request';
  const context = doc.createElement('p');
  context.textContent = 'SILO can pull details from the invoice. You decide what goes to AP.';
  const content = doc.createElement('div');
  content.textContent = 'Opening payment request controls…';
  panel.append(heading, context, content);
  root.replaceChildren(panel);
  const ready = requestControls(doc).then(markup => {
    content.replaceChildren(markup);
    const review = content.querySelector('.pr2-human');
    const footer = content.querySelector('.pr2-actions small');
    if (review) review.append(' Submitting may send a receipt to the requester. It does not pay the invoice.');
    if (footer) footer.textContent = 'Submission sends this request to AP for review. No payment is made.';
    const controller = mountPaymentRequest(panel, { ...options, mode: 'beacon' });
    const newRequest = doc.createElement('button');
    newRequest.type = 'button';
    newRequest.className = 'bcn-btn bcn-btn--ghost';
    newRequest.textContent = 'Start another request';
    newRequest.addEventListener('click', () => { void controller.startAnother(); });
    content.querySelector('.pr2-message:last-child')?.append(newRequest);
    return controller;
  }).catch(error => {
    content.textContent = error?.message || 'Could not open payment request controls.';
    return null;
  });
  return ready;
}
