import { openDatabase } from './db.js';
import { createApp } from './app.js';

const db = openDatabase(process.env.DB_PATH ?? './wallet.db');
const port = Number(process.env.PORT ?? 3000);
const server = createApp(db).listen(port, () => {
  console.log(`Wallet service listening on port ${server.address().port}`);
});

function close() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', close);
process.on('SIGTERM', close);
