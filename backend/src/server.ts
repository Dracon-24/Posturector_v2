import express from 'express';
import { virtualRoutes } from './hardware/virtualRoutes';

export function startServer(port: number, spoolDirectory: string) {
    const app = express();

    app.get('/', (_req, res) => {
        res.json({ message: 'Posturector backend is running' });
    });
    app.use('/api/virtual', virtualRoutes(spoolDirectory));

    return app.listen(port, '127.0.0.1', () => {
        console.log(`Posturector backend running on port ${port}`);
    });
}
