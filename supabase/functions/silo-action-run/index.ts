import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.8';
import { createHandler } from './handler.mjs';
import { checkMfaSession } from './mfa-gate.mjs';
import { checkIntegrationToken } from './integration-gate.mjs';

// The caller's JWT identifies them and records the approval; the service role
// appears only after both gates, to read the connection's token and to write
// the attempt row. See handler.mjs for the order and why it is that order.
Deno.serve(createHandler({
  makeClient: createClient,
  env: (name: string) => Deno.env.get(name) || '',
  checkIntegration: (authorization: string) => checkIntegrationToken(authorization),
  checkMfa: (authorization: string) => checkMfaSession({
    supabaseUrl: Deno.env.get('SUPABASE_URL'),
    anonKey: Deno.env.get('SUPABASE_ANON_KEY'),
    authorization,
  }),
}));
