// Thin by design: the work is in handler.mjs so scripts/tests can execute it
// in node. The connected read is silo-action-run's own readVisibleConnection,
// bundled here, so a connection's token is still read by that one module.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.8';
import { createBuildRunHandler } from './handler.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
Deno.serve(createBuildRunHandler({
  env,
  // Claims due builds, reads the owner's connections under the owner's RLS
  // and stores the run. Every SILO read is silo_build_read_as_owner, which
  // runs as the build's owner.
  createDb: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  fetchImpl: fetch,
}));
