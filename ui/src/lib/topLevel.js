// Each Tsum at its highest skill level: what the Stats page's Tsum table,
// efficiency chart and Head to head, and the Tsum page's rankings, show by
// default instead of every level together, so a Tsum is ranked as it plays
// now and not dragged down by the rounds it played before it levelled up.
// A level counts only with MIN_ROUNDS rounds or more in the filter; a Tsum
// with no such level keeps every level together. The rows come from a
// summary's tsumLevels (summary.go: StatSet.TsumLevels), beside its tsums.
import {MIN_ROUNDS} from './format.js';

/**
 * Each Tsum's highest skill level (1-10, as text) with MIN_ROUNDS rounds or
 * more among levels (tsumLevels rows): Map(tsum → level). A Tsum without one
 * is not in it.
 */
export function topLevels(levels) {
  const top = new Map();
  for (const l of levels ?? []) {
    if (l.skill === '' || l.rounds < MIN_ROUNDS) continue;
    const had = top.get(l.tsum);
    if (had === undefined || Number(l.skill) > Number(had)) top.set(l.tsum, l.skill);
  }
  return top;
}

/**
 * A summary's stat set ({tsums, tsumLevels}) with each Tsum's row at the
 * level top gives it (topLevels), else its every-level row. Each row gets
 * `level`: the level it is of, or null for every level together, and
 * `allRounds`: the Tsum's rounds over every level, which a rounds cut and a
 * share go by, so a row is kept or dropped whatever level it shows. A set
 * without tsumLevels (an older server) keeps its rows, each null.
 */
export function atTopLevel(set, top) {
  const byKey = new Map((set?.tsumLevels ?? []).map(l => [`${l.tsum}\u001f${l.skill}`, l]));
  return (set?.tsums ?? []).map(t => {
    const level = top.get(t.tsum);
    const row = level === undefined ? undefined : byKey.get(`${t.tsum}\u001f${level}`);
    return row ? {...row, level, allRounds: t.rounds} : {...t, level: null, allRounds: t.rounds};
  });
}

/** A row's level as a label: "Skill 7", or "All levels" when it is every level together. */
export const levelLabel = level => (level ? `Skill ${level}` : 'All levels');

/**
 * A link's skill level as one level: the filter picks one ('6', '-1' for not recorded) or none
 * (''), each Tsum then at its highest. Links from when Stats ticked several ('4,6') open at the
 * highest listed; 'all' and other words pass through for the Tsum page.
 */
export function oneLevel(v) {
  if (!v || !String(v).includes(',') && !/^-?\d+$/.test(String(v))) return v ?? '';
  const levels = String(v).split(',').map(Number).filter(n => Number.isInteger(n) && (n > 0 || n === -1));
  return levels.length ? String(Math.max(...levels)) : '';
}
