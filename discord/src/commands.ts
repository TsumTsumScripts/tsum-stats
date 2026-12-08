// The app's slash commands, as Discord's API takes them. tools/register.mjs sends this list to
// Discord (it replaces the whole set); the Worker reads the same names. Plain TypeScript that
// Node can strip (no enums), since register.mjs imports it directly.

/** Discord's option types. */
export const STRING = 3, INTEGER = 4;
/** Installed to a server, and to a user (usable anywhere they are). */
export const INTEGRATION_TYPES = [0, 1];
/** A server channel, a DM with the bot, and other DMs and group DMs. */
export const CONTEXTS = [0, 1, 2];

/** A Tsum option: Discord asks the Worker for suggestions as the player types. */
const tsum = (n: number, required: boolean) => ({
  type: STRING, name: `tsum${n}`, description: n === 1 ? "A Tsum to compare" : "Another Tsum", required, autocomplete: true,
});

export const COMPARE = {
  name: "compare",
  description: "Compare Tsums head to head on the global stats",
  integration_types: INTEGRATION_TYPES,
  contexts: CONTEXTS,
  options: [
    tsum(1, true),
    tsum(2, true),
    tsum(3, false),
    tsum(4, false),
    { type: STRING, name: "unit", description: "Coins or medals (default: coins)", choices: [
      { name: "Coins", value: "coins" }, { name: "Medals", value: "medals" },
    ] },
    { type: INTEGER, name: "days", description: "How far back (default: 7 days)", choices: [
      { name: "Last 7 days", value: 7 }, { name: "Last 30 days", value: 30 }, { name: "Last 90 days", value: 90 },
    ] },
    { type: INTEGER, name: "skill", description: "Only rounds at this skill level", min_value: 1, max_value: 6 },
    { type: STRING, name: "build", description: "Only one game build (default: both)", choices: [
      { name: "Global", value: "global" }, { name: "Japan", value: "jp" },
    ] },
  ],
};

export const COMMANDS = [COMPARE];
