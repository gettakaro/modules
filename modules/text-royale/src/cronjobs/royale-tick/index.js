import { data } from '@takaro/helpers';
import { readConfig, textContext, loadState, withLock, advance, isActive } from './royale-helpers.js';

async function main() {
  const { module: mod } = data;
  const moduleId = mod.moduleId;
  const { state: peek } = await loadState(moduleId);
  if (!isActive(peek)) return;

  const cfg = readConfig(mod.userConfig);
  const ctx = await textContext();
  // quiet: when a command holds the lock right now, skip this minute instead of waiting.
  const res = await withLock(moduleId, ({ row, state }) => advance(moduleId, row, state, cfg, ctx), { quiet: true });
  if (res === null) console.log('text-royale: busy, skipped this minute');
}

await main();
