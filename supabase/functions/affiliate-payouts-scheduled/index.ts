// Thin by design: the work is in handler.mjs so scripts/tests can execute it
// in node, and the PayPal send path is imported from affiliate-payouts rather
// than copied. Changing either file means BOTH functions need deploying
// (supabase/functions/CLAUDE.md, the shared-import rule).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.116.0';
import { verifySchedulerIdentity } from './oidc.mjs';
import { createScheduledPayoutsHandler } from './handler.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
Deno.serve(createScheduledPayoutsHandler({
  env, verifyIdentity: verifySchedulerIdentity,
  // Service role only, and deliberately: there is no caller to judge. The
  // authority for this run is the verified GitHub OIDC token, and every
  // tenant boundary below is an explicit company id read from the row the
  // database itself selected.
  createDb: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  fetchImpl: fetch,
}));
