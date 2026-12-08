// Sends the app's slash commands (src/commands.ts) to Discord, replacing the whole set there.
// Run by hand when a command changes, with the bot token (developer portal, Bot) in the
// environment; the token is never stored in this repo or in the Worker. Typed without echo, it
// stays out of the shell's history too:
//
//   read -s DISCORD_BOT_TOKEN && export DISCORD_BOT_TOKEN
//   npm run register -- --guild ID           only that server, at once (for testing)
//   npm run register -- --guild ID --clear   take the test server's copies away again
//   npm run register -- --global             every server and DM (can take a while to show)
//
// One of --guild or --global is required, so a typo can never replace the global set. The app
// id comes from wrangler.jsonc, so the two never disagree.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { COMMANDS } from '../src/commands.ts';

const fail = msg => {
  console.error(msg);
  process.exit(1);
};

let args;
try {
  args = parseArgs({ strict: true, options: { guild: { type: 'string' }, global: { type: 'boolean' }, clear: { type: 'boolean' } } }).values;
} catch (e) {
  fail(`${e.message}\nUse --guild <server id> [--clear], or --global [--clear].`);
}
if (Boolean(args.guild) === Boolean(args.global)) fail('Give exactly one of --guild <server id> or --global.');
if (args.guild && !/^\d{15,22}$/.test(args.guild)) fail('--guild takes a server id (right-click the server, Copy Server ID).');

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) fail('Set DISCORD_BOT_TOKEN (developer portal, Bot, Reset Token): read -s DISCORD_BOT_TOKEN && export DISCORD_BOT_TOKEN');

const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const ids = [...config.matchAll(/^\s*"DISCORD_APP_ID":\s*"(\d+)"/gm)].map(m => m[1]);
if (ids.length !== 1) fail(`Expected one DISCORD_APP_ID in wrangler.jsonc, found ${ids.length}.`);
const appId = ids[0];

const target = args.guild ? `server ${args.guild}` : 'everywhere (global)';
const body = args.clear ? [] : COMMANDS;
console.log(`${args.clear ? 'Clearing the commands' : `Registering ${COMMANDS.map(c => '/' + c.name).join(', ')}`} for app ${appId}, ${target}…`);

const url = `https://discord.com/api/v10/applications/${appId}` + (args.guild ? `/guilds/${args.guild}/commands` : '/commands');
const res = await fetch(url, {
  method: 'PUT',
  headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const text = await res.text();
if (!res.ok) fail(`Discord answered ${res.status}: ${text}`);
const now = JSON.parse(text).map(c => '/' + c.name);
console.log(`Done: ${now.length ? now.join(', ') : 'no commands'} ${target}.`);
