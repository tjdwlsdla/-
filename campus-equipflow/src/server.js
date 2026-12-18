import 'dotenv/config';
import { initDb } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const db = initDb({ seed: true });
const app = createApp(db);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Campus EquipFlow listening on http://0.0.0.0:${PORT}`);
});
