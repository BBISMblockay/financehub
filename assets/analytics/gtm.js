// Google Tag Manager for SILO's PUBLIC pages only: the home / landing page, the
// standalone early-access pages and the legal pages. The product itself
// (/v2/, /v3/, login, set-password) is deliberately untagged, so nothing a
// customer sees or does inside a workspace reaches an analytics tag.
//
// One container id in one file, loaded by each public page, so changing or
// removing the container is a one-line edit here instead of a sweep of HTML.
// This is the standard GTM loader: seed dataLayer, record gtm.start, then
// fetch the container asynchronously.
(function () {
  var containerId = 'GTM-WH625M86';
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
  var tag = document.createElement('script');
  tag.async = true;
  tag.src = 'https://www.googletagmanager.com/gtm.js?id=' + containerId;
  (document.head || document.documentElement).appendChild(tag);
})();
