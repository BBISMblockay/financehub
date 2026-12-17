// Thin by design: the work is in handler.mjs so scripts/tests can execute it
// in node. Shared imports from ../silo-chat are bundled here, so this function
// deploys whenever it changes, and silo-chat is not touched by it.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.116.0';
import { createBackgroundHandler } from './handler.mjs';

const env = (name: string) => Deno.env.get(name) ?? '';
Deno.serve(createBackgroundHandler({
  env,
  // Claims, lists declared tools and stores findings. It never reads business
  // rows: silo_delegate_read runs each read as the person who allowed it.
  createDb: () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  }),
  fetchImpl: fetch,
}));
