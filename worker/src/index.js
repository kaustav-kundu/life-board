// Life Board Worker: the board's files, its API, and the nightly backup.
// See README.md, "Run your own board".

import { handle } from './app.js';
import { runBackups } from './backup.js';

export default {
  fetch(request, env) {
    return handle(request, env);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(runBackups(env).then((out) => console.log('backup', JSON.stringify(out))));
  },
};
