const { mkdirSync } = require('node:fs');
const { resolve } = require('node:path');

const data = resolve(process.env.PJT_I_WEB_DATA || resolve(__dirname, '../web-data'));
const port = Number(process.env.PJT_I_WEB_PORT || 4300);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid web backend port');
mkdirSync(data, { recursive: true });
process.env.PJT_I_DATABASE_PATH = resolve(data, 'posture.db');

require('../dist/server').startServer(port, resolve(data, 'virtual-pending'));
