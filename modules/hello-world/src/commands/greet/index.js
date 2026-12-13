import { data, takaro } from '@takaro/helpers';

// The `name` argument's defaultValue in module.json: Takaro fills it in when the player gives no name.
const NO_NAME = '-';

async function main() {
  const { arguments: args, player } = data;
  const given = typeof args.name === 'string' ? args.name.trim() : '';
  const name = given && given !== NO_NAME ? given : player.name;

  console.log(`Greeting: Hello, ${name}!`);

  await takaro.gameserver.gameServerControllerSendMessage(data.gameServerId, {
    message: `Hello, ${name}!`,
    opts: {},
  });
}

await main();
