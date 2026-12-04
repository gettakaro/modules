import { data } from '@takaro/helpers';
import { KEYS, getVar, setVar } from './critter-helpers.js';

// Remember when players last chatted. Written at most once a minute to keep API calls low.
const THROTTLE_MS = 60000;

async function main() {
  // Server messages and Takaro whispers have no player.
  if (!data.player) return;
  const nowMs = Date.now();
  const { value } = await getVar(KEYS.lastChat);
  const last = value ? new Date(value).getTime() : 0;
  if (Number.isFinite(last) && nowMs - last < THROTTLE_MS) return;
  await setVar(KEYS.lastChat, new Date(nowMs).toISOString());
}

await main();
