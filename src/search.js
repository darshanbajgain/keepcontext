// Full-text search over entries (SQLite FTS5): best matches first, word forms (payment / payments), accents, prefixes.
// The index is a TEMP table in memory, filled at start and kept in step by TEMP triggers. hub.db itself never changes,
// so backups, older versions and Node builds without FTS5 (some 22.x) keep working; those get the basic search.
import { db } from './db.js';

export const fullText = (() => {
  try {
    db.exec('PRAGMA temp_store = MEMORY'); // never write entry text to temporary files
    db.exec(`CREATE VIRTUAL TABLE temp.entries_fts USING fts5(title, body, tags, repo,
      tokenize = "porter unicode61 remove_diacritics 2 categories 'L* N* Co Mn Mc'")`); // Mn, Mc: vowel signs (Nepali, Hindi…)
  } catch (e) {
    if (/no such module/.test(e.message)) return false;
    throw e;
  }
  const add = (r) => `INSERT INTO entries_fts(rowid, title, body, tags, repo) VALUES(${r}.id, ${r}.title, ${r}.body, ${r}.tags, coalesce(${r}.repo, ''));`;
  db.exec(`INSERT INTO temp.entries_fts(rowid, title, body, tags, repo) SELECT id, title, body, tags, coalesce(repo, '') FROM entries;
    CREATE TEMP TRIGGER entries_fts_add AFTER INSERT ON main.entries BEGIN ${add('new')} END;
    CREATE TEMP TRIGGER entries_fts_del AFTER DELETE ON main.entries BEGIN DELETE FROM entries_fts WHERE rowid = old.id; END;
    CREATE TEMP TRIGGER entries_fts_upd AFTER UPDATE OF title, body, tags, repo ON main.entries BEGIN
      DELETE FROM entries_fts WHERE rowid = old.id; ${add('new')} END;`);
  return true;
})();

// Left out of a search unless there is nothing else, so a question works too ("what did I decide about payments?").
const STOP = new Set(('a about an and any are as at be been but by can could did do does for from had has have how i if in into is it its me my of on or our '
  + 'should so than that the their them then there these they this to us was we were what when where which who why will with would you your').split(' '));

const bare = (w) => w.replace(/[^\p{L}\p{N}\p{M}]/gu, '');

/** The words worth searching for, at most 20. */
function searchWords(q) {
  const all = String(q).replaceAll('\0', '').toLowerCase().split(/\s+/)
    .map((w) => w.replace(/^["'“‘(#]+(?=.)/, '').replace(/(?<=.)["'”’),.;:!?]+$/, '')).filter(Boolean);
  const words = all.filter((w) => !STOP.has(w));
  return [...new Set(words.length ? words : all)].slice(0, 20);
}

/**
 * SQL for a search: { all, any, with, join, joinArgs, order }.
 * all: every word matches, as a word form, a prefix or anywhere inside the text ("context" finds KeepContext).
 * any: some word matches, for when `all` finds nothing. Each is { sql, args }.
 */
export function searchSql(q) {
  const words = searchWords(q);
  if (!words.length) return null;
  const quote = (w) => `"${w.replaceAll('"', '""')}"`;
  // Whole word and prefix both count, so exact words rank higher. One letter (or "c++") is too vague for the index.
  const match = (w) => (fullText && bare(w).length > 1 ? `${quote(w)} OR ${quote(w)}*` : null);
  const inText = (w) => ({
    sql: "lower(title || ' ' || body || ' ' || tags || ' ' || coalesce(repo, '')) LIKE ? ESCAPE '\\'",
    args: [`%${w.replace(/[\\%_]/g, '\\$&')}%`],
  });
  const indexed = (m) => ({ sql: 'id IN (SELECT rowid FROM temp.entries_fts WHERE entries_fts MATCH ?)', args: [m] });
  const combine = (parts, op) => ({ sql: `(${parts.map((p) => p.sql).join(op)})`, args: parts.flatMap((p) => p.args) });

  const all = combine(words.map((w) => (match(w) ? combine([indexed(match(w)), inText(w)], ' OR ') : inText(w))), ' AND ');
  const matches = words.map(match).filter(Boolean).join(' OR ');
  const any = words.length < 2 ? null : matches ? indexed(matches) : combine(words.map(inText), ' OR ');
  if (!matches) return { all, any, with: '', join: '', joinArgs: [], order: '' };
  return {
    all, any, joinArgs: [matches],
    // Weights: title 10, details 1, tags 6, repo 4. Lower bm25 is better; matches only inside a word come last.
    // MATERIALIZED: score once, not again for every entry (seconds with thousands of entries).
    with: 'WITH hits AS MATERIALIZED (SELECT rowid AS hit, bm25(entries_fts, 10, 1, 6, 4) AS score FROM temp.entries_fts WHERE entries_fts MATCH ?)',
    join: 'LEFT JOIN hits ON hit = id',
    order: 'score IS NULL, score, ',
  };
}
