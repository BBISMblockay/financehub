import { createRemoteJWKSet, jwtVerify } from 'npm:jose@6.2.12';

const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`));
const repository = 'BBISMblockay/financehub';
const repositoryId = '1110494889';
const ownerId = '227868936';
// The job runs in the `sync` environment, which is where its secrets live. A
// job that names an environment gets a subject of the form
// repo:<owner>/<repo>:environment:<name> -- NEVER the ref form -- so the ref
// form alone refused the first live Friday run (2026-12-04, run 47311525423).
// The ref and branch are still pinned below by their own claims.
const environment = 'sync';
// The one workflow that pays affiliates on a schedule. Nothing else -- not a
// PR, not a fork, not another job on main -- may spend a company's PayPal balance.
export const WORKFLOWS = [
  `${repository}/.github/workflows/affiliate-autopay.yml@refs/heads/main`,
];

export async function verifySchedulerIdentity(token, audience, verificationKeys = keys) {
  const { payload } = await jwtVerify(token, verificationKeys, {
    issuer, audience, algorithms: ['RS256'], maxTokenAge: '10m',
    requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'jti'], clockTolerance: 5,
  });
  const subjects = [
    `repo:${repository}:environment:${environment}`,
    `repo:BBISMblockay@${ownerId}/financehub@${repositoryId}:environment:${environment}`,
    // Kept so the gate still holds if the job ever stops naming an environment.
    `repo:${repository}:ref:refs/heads/main`,
    `repo:BBISMblockay@${ownerId}/financehub@${repositoryId}:ref:refs/heads/main`,
  ];
  if (!subjects.includes(payload.sub) || payload.repository !== repository ||
      (payload.environment !== undefined && payload.environment !== environment) ||
      payload.repository_id !== repositoryId || payload.repository_owner_id !== ownerId ||
      payload.ref !== 'refs/heads/main' || payload.ref_type !== 'branch' ||
      !WORKFLOWS.includes(payload.workflow_ref) ||
      !['schedule', 'workflow_dispatch'].includes(payload.event_name) ||
      payload.runner_environment !== 'github-hosted') throw new Error('scheduler_identity_rejected');
  return payload;
}
