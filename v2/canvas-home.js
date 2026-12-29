/* canvas-home.js -- does this workspace start on the canvas, and where is it?
 *
 * entities.meta.canvas_home is company DATA: the database puts 'on' on a
 * workspace as it is created (onboarding_chat_for_new_company), and a company
 * without it keeps the pages it has. Every door that sends someone to their
 * first screen asks here, so there is one answer. It is a landing preference,
 * not access: RLS decides what the canvas can show.
 */
(function () {
  'use strict';
  const HOME = '/v2/today.html?canvas=beacon';
  const SETUP = HOME + '&setup=1';
  window.SiloCanvasHome = {
    HOME, SETUP,
    on: (meta) => !!meta && meta.canvas_home === 'on',
    /** The same place, for someone back from connecting an app. */
    returned: (from) => SETUP + '&returned=' + encodeURIComponent(from || 'integrations'),
  };
})();
