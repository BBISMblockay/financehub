// mcp-oauth-callback -- thin wiring. The work, and the tests, are in handler.mjs.
//
// Called by the VENDOR in the person's browser, so it carries no Supabase JWT:
// it must be listed in NO_JWT_FUNCTIONS in deploy-edge-function.yml, or it
// rejects the vendor's redirect before the handler runs.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleCallback } from './handler.mjs';

Deno.serve(async (req) => {
  return await handleCallback({
    req,
    env: {
      SUPABASE_URL: Deno.env.get('SUPABASE_URL'),
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
      SILO_APP_URL: Deno.env.get('SILO_APP_URL'),
    },
    fetchImpl: fetch,
    createClient,
  });
});
