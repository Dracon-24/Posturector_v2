const { mkdirSync, existsSync } = require('node:fs');
const { resolve } = require('node:path');

const hosted = process.argv.includes('--hosted');
const publicSite = hosted && process.env.POSTURECTOR_PUBLIC === '1';
const frontend = resolve(__dirname, '../../web/dist');
if (hosted && !publicSite && (!process.env.PJT_I_WEB_DATA || !process.env.POSTURECTOR_PASSWORD || !process.env.POSTURECTOR_USERNAME)) {
    throw new Error('Hosted mode requires PJT_I_WEB_DATA, POSTURECTOR_USERNAME and POSTURECTOR_PASSWORD');
}
if (hosted && !existsSync(resolve(frontend, 'index.html'))) {
    throw new Error('Build the web frontend before starting hosted mode');
}

const data = resolve(process.env.PJT_I_WEB_DATA || resolve(__dirname, '../web-data'));
const port = Number((hosted && process.env.PORT) || process.env.PJT_I_WEB_PORT || 4300);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid web backend port');
if (!publicSite) {
    mkdirSync(data, { recursive: true });
    process.env.PJT_I_DATABASE_PATH = resolve(data, 'posture.db');
}

require('../dist/server').startServer(port, resolve(data, 'virtual-pending'), publicSite ? { frontend, public: true } : hosted ? {
    frontend,
    public: false,
    username: process.env.POSTURECTOR_USERNAME,
    password: process.env.POSTURECTOR_PASSWORD,
} : undefined);
