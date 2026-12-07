// Thin by design: the work is in handler.mjs so scripts/tests can execute it
// in node. The prompt itself is imported from silo-chat rather than copied --
// changing any of those files means BOTH functions need deploying
// (supabase/functions/CLAUDE.md, the shared-import rule), and the prefix
// fingerprint in handler.mjs is what makes a half-deployed pair visible
// instead of quietly expensive.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.116.0';
import { createPromptWarmHandler } from './handler.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
Deno.serve(createPromptWarmHandler({
  env,
  // Service role only, and deliberately: there is no caller to judge. The
  // authority for a run is the scheduler's shared key, and every tenant
  // boundary below is an explicit company id that the database's own candidate
  // list produced.
  createDb: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  fetchImpl: fetch,
}));
