import Database from 'better-sqlite3';

const databasePath = process.env.PJT_I_DATABASE_PATH;
if (!databasePath) {
    throw new Error('Set PJT_I_DATABASE_PATH or start the backend with npm run start:web');
}

const db = new Database(databasePath);
db.pragma('journal_mode = WAL');

export default db;
