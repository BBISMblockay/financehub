import { readFile } from 'node:fs/promises';
import { evaluateBeaconParity, parityOperationsFromInventory } from './lib/beacon-parity-gate.mjs';

const [revision, evidencePath, requestedOperation] = process.argv.slice(2);
if (!revision || !evidencePath) {
  console.error('Usage: node scripts/beacon-parity-report.mjs <verified-deployed-sha> <test-evidence.json> [operation-id]');
  process.exit(2);
}
const catalog = JSON.parse(await readFile(new URL('../docs/ops/beacon-capability-inventory.json', import.meta.url), 'utf8'));
const evidence = JSON.parse(await readFile(evidencePath, 'utf8'));
const operations = parityOperationsFromInventory(catalog).filter(row => !requestedOperation || row.id === requestedOperation);
if (!operations.length) throw Error('No matching operation.');
const outcomes = evaluateBeaconParity(operations, evidence, revision);
const counts = {};
for (const row of outcomes) counts[row.status] = (counts[row.status] || 0) + 1;
console.log(JSON.stringify({ revision, auditedCatalogRows: catalog.operations.length, proofObligations: outcomes.length, counts, outcomes }, null, 2));
