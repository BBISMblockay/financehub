/* Apply migration files to a Supabase project through the Management API's
 * query endpoint, for .github/workflows/auto-apply-migrations.yml.
 *
 * WHY THIS ENDPOINT. Applying SQL otherwise needs the database password
 * (psql, or the Supabase CLI's `db push`). The Management API needs only the
 * SUPABASE_ACCESS_TOKEN the deploy and drift-check workflows already hold, so
 * no new credential has to exist for a merge to apply its own migration.
 *
 * WHAT THIS DEPENDS ON. A migration must be all-or-nothing: a file that fails
 * half way through is the one outcome nobody can clean up by reading a diff.
 * One request carries the whole file, and Postgres wraps a multi-statement
 * simple query in an IMPLICIT transaction, so the first error rolls the rest
 * back. That is an assumption about somebody else's API, so it is TESTED ON
 * EVERY RUN rather than trusted: `probe` sends a statement that creates a
 * schema followed by one that must fail, and then asks whether the schema
 * survived. If it did, the endpoint is not transactional, the probe's schema
 * is dropped and NOTHING is applied. Fails closed in every direction -- an
 * unexpected success, an unreadable answer or an error on the check all stop
 * the run.
 *
 * A file carrying its own BEGIN / COMMIT manages itself; nothing here wraps a
 * transaction around it, which would mis-nest.
 *
 * Pure apart from what is injected (`runSql`, `readFile`, `log`), so every
 * path is tested without a network: scripts/tests/apply-migrations.test.mjs.
 */

export const PROBE_SCHEMA = '_silo_apply_atomicity_probe';

/** Version and name from a migration filename, the way Supabase keys them. */
export function parseMigrationFile(filePath) {
  const base = String(filePath).split('/').pop() || '';
  if (!base.endsWith('.sql')) return { error: 'not a .sql file' };
  const stem = base.slice(0, -4);
  const underscore = stem.indexOf('_');
  const version = underscore === -1 ? stem : stem.slice(0, underscore);
  const name = underscore === -1 ? '' : stem.slice(underscore + 1);
  if (!/^[0-9]{6,20}$/.test(version)) return { error: 'filename does not start with a version timestamp' };
  // The version and name reach SQL as literals. Keep them to characters that
  // cannot end a string literal rather than trusting an escape.
  if (!/^[A-Za-z0-9_.-]*$/.test(name)) return { error: 'unsupported characters in the filename' };
  return { version, name, base };
}

/** `--` and block comments removed, so a word in a comment is not a finding. */
export function stripSqlComments(sql) {
  return String(sql ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

/**
 * Comments, quoted literals and dollar-quoted bodies removed, so only SQL the
 * server would execute at the top level is left to match against. Without the
 * dollar-quoted part every plpgsql function body (`as $$ begin ... end; $$`)
 * would read as transaction control.
 */
export function stripSqlBodies(sql) {
  return stripSqlComments(sql)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1?\$/g, ' $BODY$ ')
    .replace(/'(?:[^']|'')*'/g, " '' ");
}

/**
 * The file as the code the server would run: comments and quoted literals gone,
 * dollar-quoted bodies kept and read the same way. `{ code, unreadable }` --
 * `unreadable` is a literal or body that never closes, which is a file this
 * workflow must not send at all rather than one it has read.
 *
 * A migration that BANS a write word has to NAME it, and the word then sits in
 * a quoted string. 20261209190000 listed `vacuum` in a CHECK holding a stored
 * query to SELECT-only, and the apply refused the whole file on it (run
 * 48399521375) -- as it would for any future file carrying a word list. The
 * bodies cannot go the way stripSqlBodies drops them: 19 migrations define a
 * `refresh materialized view concurrently` function and several call it in the
 * same file, which is exactly what the CONCURRENTLY refusal is for.
 *
 * ONE CHARACTER AT A TIME, in the order the server reads it, because every
 * shortcut here fails OPEN -- it ends a string early or late, swallows the
 * statements in between, and the guard then passes a file it exists to refuse.
 * Two were found by review on PR #1630 and are pinned by tests:
 *   - matching dollar quotes with a regex first pairs the `$$` of
 *     `select '$$'; vacuum analyze t; select '$$';` into one body (cycle 1), so
 *     a `$tag$` opens a body only where no string is already open;
 *   - `\'` ends nothing inside an E-string, so `select E'\''; vacuum ...` left
 *     the literal open to the next lone quote (cycle 2). A backslash escapes
 *     the next character in an E-string and NOT in a standard one, where it is
 *     an ordinary character (`standard_conforming_strings`), so reading one as
 *     the other fails open in one direction or the other.
 */
export function scanSqlCode(sql) {
  const src = String(sql ?? '');
  const n = src.length;
  let out = '';
  let unreadable = false;
  let i = 0;
  // `E'...'` only when the E stands alone: `name'...'` is not a prefix.
  const isEscapeString = (at) => {
    if (at === 0) return false;
    const prev = src[at - 1];
    if (prev !== 'e' && prev !== 'E') return false;
    const before = at >= 2 ? src[at - 2] : '';
    return !/[A-Za-z0-9_$]/.test(before);
  };
  const skipQuoted = (quote, escapes) => {
    i += 1;
    while (i < n) {
      if (escapes && src[i] === '\\') { i += 2; continue; }
      if (src[i] !== quote) { i += 1; continue; }
      if (src[i + 1] === quote) { i += 2; continue; }   // '' and "" are escapes
      i += 1;
      return;
    }
    unreadable = true;                                   // ran off the end
  };
  while (i < n) {
    if (src.startsWith('--', i)) {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? n : nl;
      out += ' ';
    } else if (src.startsWith('/*', i)) {
      let depth = 1;                                     // Postgres nests these
      i += 2;
      while (i < n && depth > 0) {
        if (src.startsWith('/*', i)) { depth += 1; i += 2; }
        else if (src.startsWith('*/', i)) { depth -= 1; i += 2; }
        else i += 1;
      }
      if (depth > 0) unreadable = true;
      out += ' ';
    } else if (src[i] === "'") {
      skipQuoted("'", isEscapeString(i));
      out += " '' ";
    } else if (src[i] === '"') {
      skipQuoted('"', false);
      out += ' "x" ';                                    // an identifier, never a keyword
    } else {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i))?.[0];
      if (tag) {
        const bodyAt = i + tag.length;
        const close = src.indexOf(tag, bodyAt);
        if (close === -1) unreadable = true;
        const bodyTo = close === -1 ? n : close;
        const raw = src.slice(bodyAt, bodyTo);
        const body = scanSqlCode(raw);
        // A body that does not read as SQL is usually PROSE -- a doc comment
        // with an apostrophe in it, which 11 migrations have. Keep it RAW
        // rather than call the file unreadable: a keyword in prose is then a
        // needless refusal, which is the safe direction, where dropping the
        // body could hide a real statement.
        out += ` ${tag} ${body.unreadable ? raw : body.code} ${tag} `;
        i = close === -1 ? n : close + tag.length;
      } else {
        out += src[i];
        i += 1;
      }
    }
  }
  return { code: out, unreadable };
}

/** Just the code of {@link scanSqlCode}. */
export function stripSqlStrings(sql) {
  return scanSqlCode(sql).code;
}

/** Why this file must not be applied by this workflow, or null. */
export function refusalReason(sql) {
  const { code: bare, unreadable } = scanSqlCode(sql);
  if (unreadable) {
    // A literal, comment or body that never closes. The file cannot be read as
    // SQL, so no guard below it means anything: refuse rather than send it.
    return 'has an unterminated string, comment or dollar-quoted body, so it cannot be read as SQL';
  }
  if (/(^|[^a-z0-9_])concurrently([^a-z0-9_]|$)/i.test(bare)) {
    return 'uses CONCURRENTLY, which cannot run inside a transaction';
  }
  if (/(^|[^a-z0-9_])vacuum([^a-z0-9_]|$)/i.test(bare)) {
    return 'uses VACUUM, which cannot run inside a transaction';
  }
  // A file that commits its own transaction has already committed by the time
  // the schema_migrations insert runs, so a lost connection at that moment
  // would leave the migration APPLIED BUT UNRECORDED -- and a later run,
  // seeing no record, would apply it a second time. The implicit transaction
  // around the request already gives a file all-or-nothing behaviour, so an
  // explicit BEGIN/COMMIT buys nothing and costs that. Refused, reported, and
  // applied by hand (review cycle 1, PR #1405).
  // Only at the top level: `begin ... end` inside a plpgsql body is not a
  // transaction, which is why this reads the file with bodies and literals
  // stripped and anchors each keyword to the start of a statement.
  if (/(^|;)\s*(begin|start\s+transaction|commit|rollback)\b/i.test(stripSqlBodies(sql))) {
    return 'carries its own transaction control (BEGIN / COMMIT), which would commit before its schema_migrations row is written';
  }
  return null;
}

/**
 * Which commit to diff against, so no push's migrations can be lost.
 *
 * A `concurrency` group with `cancel-in-progress: false` still drops a QUEUED
 * run when a third arrives (scripts/CLAUDE.md). If that queued run was merge
 * B's, nothing else would ever look at B's migrations, because merge C diffs
 * only C's own push. So the base is the head of the last SUCCESSFUL run of
 * this workflow -- everything merged since then is considered, however many
 * runs were cancelled in between -- and the push's own `before` is only the
 * fallback. Still "only on new": nothing before the last successful apply is
 * ever looked at, and a version already recorded is skipped anyway.
 *
 * `lookup` is the ANSWER about the run history, not just a sha: `{ ok: true,
 * sha }` when the history was read (sha null means there genuinely is no
 * successful run yet), `{ ok: false, reason }` when it could not be read. The
 * difference decides everything, and conflating the two is how the loss this
 * guards against comes back: with A succeeded, B's run cancelled and the
 * Actions API answering 403 for C, falling back to this push would make C
 * apply only C, succeed, and leave B's migration behind a base that has moved
 * past it forever. So an unreadable history FAILS THE RUN instead -- the last
 * successful run stays where it is, and the next push catches everything up
 * (automated review, PR #1406).
 *
 * @param {{ lookup: { ok: boolean, sha?: string|null, reason?: string }, pushBefore?: string|null, isAncestor: (sha:string)=>boolean }} opts
 * @returns {{ base: string|null, source: 'last-success'|'push-before'|'none'|'unreadable', note?: string }}
 */
export function chooseBase({ lookup, pushBefore, isAncestor }) {
  const usable = (sha) => Boolean(sha) && !/^0{40}$/.test(String(sha)) && isAncestor(String(sha));
  if (!lookup || lookup.ok !== true) {
    return {
      base: null,
      source: 'unreadable',
      note: `could not read this workflow's run history (${lookup?.reason || 'unknown'}); refusing to guess a base, because a dropped run's migrations would be skipped for good`,
    };
  }
  if (usable(lookup.sha)) return { base: String(lookup.sha), source: 'last-success' };
  const note = lookup.sha
    ? 'the last successful run\'s commit is not an ancestor of this one; falling back to this push'
    : 'no successful run of this workflow to catch up from; using this push alone';
  if (usable(pushBefore)) return { base: String(pushBefore), source: 'push-before', note };
  return { base: null, source: 'none', note };
}

/** The file plus its schema_migrations row, as one request's worth of SQL. */
export function migrationRequestSql(sql, version, name) {
  const body = String(sql).replace(/\s+$/, '');
  const terminated = body.endsWith(';') ? body : `${body};`;
  return `${terminated}\ninsert into supabase_migrations.schema_migrations (version, name)\nvalues ('${version}', '${name}')\non conflict (version) do nothing;`;
}

function rowsOf(result) {
  return Array.isArray(result?.rows) ? result.rows : [];
}

/**
 * Is one request one transaction? Returns { ok: true } or { ok: false, reason }.
 * Never throws; a reason is always something the run can print and stop on.
 */
export async function probeAtomicity({ runSql, log = () => {} }) {
  const drop = async () => {
    const r = await runSql(`drop schema if exists ${PROBE_SCHEMA} cascade;`);
    return !r?.error;
  };

  const attempt = await runSql(
    `create schema ${PROBE_SCHEMA};\nselect 1 / 0;`,
  );
  if (!attempt?.error) {
    await drop();
    return { ok: false, reason: 'the atomicity probe did not fail when it had to divide by zero; the query endpoint did not behave as expected' };
  }

  const check = await runSql(
    `select 1 as present from information_schema.schemata where schema_name = '${PROBE_SCHEMA}';`,
  );
  if (check?.error) {
    await drop();
    return { ok: false, reason: `could not read back the atomicity probe: ${check.error}` };
  }
  if (rowsOf(check).length > 0) {
    const cleaned = await drop();
    return {
      ok: false,
      reason: `the Management API query endpoint is NOT transactional: a statement after a failure was kept. Nothing was applied${cleaned ? '' : `, and schema ${PROBE_SCHEMA} could not be dropped -- drop it by hand`}.`,
    };
  }
  log('atomicity probe: one request is one transaction');
  return { ok: true };
}

/**
 * Apply the given migration files, in the order given.
 * @returns {Promise<{ results: {file,status,detail?}[], failed: boolean }>}
 *   status is 'applied' | 'skipped' | 'refused' | 'failed' | 'not-attempted'.
 */
export async function applyMigrations({ files, readFile, runSql, log = () => {} }) {
  const results = [];
  const list = Array.isArray(files) ? files.slice() : [];
  if (list.length === 0) return { results, failed: false };

  const probe = await probeAtomicity({ runSql, log });
  if (!probe.ok) {
    for (const file of list) results.push({ file, status: 'not-attempted' });
    return { results, failed: true, abort: probe.reason };
  }

  let stop = false;
  for (const file of list) {
    if (stop) { results.push({ file, status: 'not-attempted' }); continue; }

    const parsed = parseMigrationFile(file);
    if (parsed.error) {
      results.push({ file, status: 'failed', detail: parsed.error });
      stop = true;
      continue;
    }

    const recorded = await runSql(
      `select 1 as applied from supabase_migrations.schema_migrations where version = '${parsed.version}';`,
    );
    if (recorded?.error) {
      results.push({ file, status: 'failed', detail: `could not read schema_migrations: ${recorded.error}` });
      stop = true;
      continue;
    }
    if (rowsOf(recorded).length > 0) {
      log(`skip    ${parsed.base} (version ${parsed.version} already recorded)`);
      results.push({ file, status: 'skipped' });
      continue;
    }

    let sql;
    try { sql = await readFile(file); }
    catch (err) {
      results.push({ file, status: 'failed', detail: `could not read the file: ${err?.message || err}` });
      stop = true;
      continue;
    }

    const refusal = refusalReason(sql);
    if (refusal) {
      log(`refuse  ${parsed.base} -- ${refusal}`);
      results.push({ file, status: 'refused', detail: refusal });
      stop = true;
      continue;
    }

    log(`apply   ${parsed.base}`);
    const applied = await runSql(migrationRequestSql(sql, parsed.version, parsed.name));
    if (applied?.error) {
      results.push({ file, status: 'failed', detail: applied.error });
      stop = true;
      continue;
    }
    results.push({ file, status: 'applied' });
  }

  return { results, failed: results.some((r) => r.status === 'failed' || r.status === 'refused') };
}
