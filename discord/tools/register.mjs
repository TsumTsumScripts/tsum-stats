// Sends the app's slash commands (src/commands.ts) to Discord, replacing the whole set. Run by
// hand when a command changes, with the bot token (developer portal, Bot) in the environment;
// the token is never stored anywhere in this repo or in the Worker:
//
//   DISCORD_BOT_TOKEN=... npm run register               every server and DM (can take a while to show)
//   DISCORD_BOT_TOKEN=... npm run register -- --guild ID only that server, at once (for testing)
//
// The app id comes from wrangler.jsonc, so the two never disagree.
import { readFileSync } from 'node:fs';
import { COMMANDS } from '../src/commands.ts';

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) {
  console.error('Set DISCORD_BOT_TOKEN (developer portal, Bot, Reset Token).');
  process.exit(1);
}
const config = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const appId = config.match(/"DISCORD_APP_ID":\s*"(\d+)"/)?.[1];
if (!appId) {
  console.error('No DISCORD_APP_ID in wrangler.jsonc.');
  process.exit(1);
}
const at = process.argv.indexOf('--guild');
const guild = at > 0 ? process.argv[at + 1] : null;
if (at > 0 && !/^\d+$/.test(guild ?? '')) {
  console.error('--guild takes a server id (right-click the server, Copy Server ID).');
  process.exit(1);
}

const url = `https://discord.com/api/v10/applications/${appId}` + (guild ? `/guilds/${guild}/commands` : '/commands');
const res = await fetch(url, {
  method: 'PUT',
  headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify(COMMANDS),
});
const text = await res.text();
if (!res.ok) {
  console.error(`Discord answered ${res.status}: ${text}`);
  process.exit(1);
}
const names = JSON.parse(text).map(c => '/' + c.name).join(', ');
console.log(`Registered ${names} ${guild ? `in server ${guild}` : 'everywhere'}.`);
