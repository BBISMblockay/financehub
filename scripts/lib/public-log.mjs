// Workflow logs are readable by anyone who can see the repository, so a log line carries
// what happened and never an amount of money. The figures stay in the database.
const MONEY = /(^|_)(cents|amount|revenue|spend|sales|net|gross|price|balance|payout)$/i;

/** JSON for a log line, with every money field left out at any depth. Counts, ids, dates and statuses stay. */
export const logJson = value => JSON.stringify(value, (key, v) => typeof v !== 'object' && MONEY.test(key) ? undefined : v);
