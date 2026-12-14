// /tsumstats compare's figures: the global engine (the page's own, ui/src/lib/global/engine.js)
// run over the command's Tsums with a fresh slimming loader, then the head-to-head card's rows
// (ui/src/lib/headToHead.js, the Stats page's panel's), with the card's stricter rules for a
// winner, as its picture travels without the page around it (docs/DISCORD-BOT.md: Figures):
// - a Tsum needs MIN_ROUNDS rounds and the manifest's minContributors players in the range to
//   win a row; it still shows its figures;
// - a row has a winner only where its luck test rules out chance (expected coins'), so medal
//   rows, which have no margin yet, never crown one.
import { createGlobalEngine } from "../../ui/src/lib/global/engine.js";
import { headToHead as headToHeadJs, headToHeadRows } from "../../ui/src/lib/headToHead.js";
import { MIN_ROUNDS, playersIn } from "../../ui/src/lib/format.js";
import catalog from "../../ui/public/data/catalog.json";
import { BY_ID } from "./autocomplete";
import { type CompareRequest, filterOf, firstDay, linkOf } from "./filter";
import { MAX_PARTS, type Manifest, partsFrom, slimLoader } from "./load";

const COLORS = new Map((catalog.tsums as { id: string; color?: string }[]).map(t => [t.id, t.color]));
/** A column's colour when the catalog has none. */
export const NO_COLOR = "#8a9a94";

export interface Cell { value: number | null; text: string; best: boolean; bar: number | null }
export interface Row { label: string; better: string; cells: Cell[] }
export interface Column {
  id: string;
  name: string;
  color: string;
  rounds: number;
  /** The skill level its figures are of: its highest with MIN_ROUNDS rounds; null for every level together (or the one asked for). */
  level: string | null;
  /** Players over the range; null when the manifest doesn't say. */
  players: number | null;
  /** May win a row: enough rounds and players. */
  ranked: boolean;
  /** Why not, or "", shown under its name. */
  note: string;
  /** Rows it won, and of how many with a winner. */
  wins: number;
  leader: boolean;
}
export interface Comparison {
  request: CompareRequest;
  columns: Column[];
  rows: Row[];
  /** Rows that crowned a winner. */
  contests: number;
  /** When the global site's files were made (the manifest's generatedAt). */
  generatedAt: string;
  link: string;
}

/** headToHead() as typed here: the module is plain JS, whose inferred types are loose. */
const headToHead = headToHeadJs as unknown as (o: {
  rows: unknown[]; picked: string[]; coins: string; approx: boolean; ranked: (id: string) => boolean; sureOnly: boolean;
}) => { heads: { id: string; leader: boolean; wins: number; contests: number }[]; body: Row[] };

/** A range too long for one command (more part files than MAX_PARTS). */
export class TooMuch extends Error {}

/** `loader` is the command's own (slimLoader's for the picked Tsums), when its manifest was already read. */
export async function compare(global: Fetcher, request: CompareRequest, now = new Date(),
  loader = slimLoader(global, new Set(request.picked))): Promise<Comparison> {
  const manifest: Manifest = await loader.manifest();
  const from = firstDay(request.days, now);
  if (partsFrom(manifest, from) > MAX_PARTS) throw new TooMuch(`${partsFrom(manifest, from)} parts from ${from}`);

  const engine = createGlobalEngine(loader);
  const summary = await engine.call("summary", filterOf(request, now));
  const rows = headToHeadRows(summary);
  const byId = new Map<string, { rounds?: number; level?: string | null }>(rows.map((r: { tsum: string }) => [r.tsum, r]));
  const manifestRows = new Map((manifest.tsums ?? []).map(t => [t.tsum, t]));
  const minPlayers = manifest.minContributors ?? 0;
  const medalTsums = new Set(manifest.medalTsums ?? []);

  const base = request.picked.map(id => {
    const rounds = byId.get(id)?.rounds ?? 0;
    const players: number | null = playersIn(manifestRows.get(id), { days: String(request.days), from })?.n ?? null;
    // In Medals mode only rounds that earn medals count, so a Tsum that earns none has no rounds.
    const note = request.unit === "medals" && medalTsums.size && !medalTsums.has(id) ? "earns no medals"
      : !rounds ? "no rounds"
      : rounds < MIN_ROUNDS ? "too few rounds"
      : players !== null && players < minPlayers ? "too few players" : "";
    return { id, rounds, level: byId.get(id)?.level ?? null, players, note, ranked: rounds >= MIN_ROUNDS && (players === null || players >= minPlayers) };
  });
  const ranked = new Map(base.map(c => [c.id, c.ranked]));
  const card = headToHead({
    rows, picked: request.picked, coins: request.unit === "medals" ? "medals" : "", approx: true,
    ranked: (id: string) => ranked.get(id) ?? false, sureOnly: true,
  });

  return {
    request,
    columns: base.map((c, i) => ({
      ...c,
      name: BY_ID.get(c.id)?.name ?? c.id,
      color: COLORS.get(c.id) || NO_COLOR,
      wins: card.heads[i].wins,
      leader: card.heads[i].leader,
    })),
    rows: card.body.map(r => ({ label: r.label, better: r.better, cells: r.cells.map(c => ({ value: c.value, text: c.text, best: c.best, bar: c.bar })) })),
    contests: card.heads[0]?.contests ?? 0,
    generatedAt: manifest.generatedAt ?? "",
    link: linkOf(request),
  };
}
