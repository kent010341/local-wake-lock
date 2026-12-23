// Node resolves this file to its real path, so the import works through a linked skill directory.
import { DEFAULT_PORT, signal } from '../../../lib/cli.mjs';
import { takeTicket } from '../../../lib/take-ticket.mjs';

const [command, ticket, ...rest] = process.argv.slice(2);
try {
  if (command === 'take' && ticket === undefined) {
    console.log(await takeTicket());
  } else if (command === 'return' && rest.length === 0) {
    console.log((await signal('done', DEFAULT_PORT, ticket)) || 'Ticket returned.');
  } else {
    throw new Error('usage: ticket.mjs take | ticket.mjs return <ticket>');
  }
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
}
