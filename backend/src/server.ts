import express from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';

type HostedOptions = { frontend: string } & ({ public: true } | { public: false; username: string; password: string });

const digest = (value: string) => createHash('sha256').update(value).digest();

export function startServer(port: number, spoolDirectory: string, hosted?: HostedOptions) {
    const app = express();

    if (hosted) {
        app.get('/healthz', (_req, res) => { res.json({ available: true }); });
    }
    if (hosted && !hosted.public) {
        const expected = digest(`${hosted.username}:${hosted.password}`);
        app.use((req, res, next) => {
            const token = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(req.get('authorization') ?? '')?.[1];
            const credentials = token ? Buffer.from(token, 'base64').toString('utf8') : '';
            res.set('Cache-Control', 'private, no-store');
            if (!timingSafeEqual(digest(credentials), expected)) {
                res.set('WWW-Authenticate', 'Basic realm="Posturector", charset="UTF-8"');
                res.status(401).send('Authentication required');
                return;
            }
            next();
        });
    }
    if (!hosted) {
        app.get('/', (_req, res) => {
            res.json({ message: 'Posturector backend is running' });
        });
    }

    if (hosted?.public) {
        app.use('/api/virtual', (_req, res) => { res.status(404).json({ error: 'This site saves sessions in the browser' }); });
    } else {
        const { virtualRoutes } = require('./hardware/virtualRoutes') as typeof import('./hardware/virtualRoutes');
        app.use('/api/virtual', virtualRoutes(spoolDirectory));
    }
    if (hosted) app.use(express.static(hosted.frontend));

    return app.listen(port, hosted ? '0.0.0.0' : '127.0.0.1', () => {
        console.log(`Posturector backend running on port ${port}`);
    });
}
