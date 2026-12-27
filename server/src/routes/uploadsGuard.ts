import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../db';
import { JWT_SECRET } from '../config';

// Evidence files (webcam frames, audio clips) hold students' faces and voices, so they are never public.
// The browser cannot send an Authorization header from <img>/<audio>, so the dashboard gets a separate
// "file token" at login: it only opens evidence files, it is useless as a login token (see authenticate),
// and it is checked against the exam's owner on every request.
export function signFileToken(userId: number, role: string): string {
    return jwt.sign({ userId, role, purpose: 'file' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '12h' });
}

export async function guardUploads(req: Request, res: Response, next: NextFunction) {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
        const name = decodeURIComponent(req.path.replace(/^\//, ''));
        if (!/^[A-Za-z0-9_.-]+$/.test(name) || name.startsWith('.')) return res.status(404).end();
        const raw = typeof req.query.ft === 'string' ? req.query.ft : '';
        const t = jwt.verify(raw, JWT_SECRET, { algorithms: ['HS256'] }) as { userId: number; role: string; purpose?: string };
        if (t.purpose !== 'file') return res.status(403).end();
        if (t.role !== 'admin') {
            if (t.role !== 'instructor') return res.status(403).end();
            const url = `/uploads/${name}`;
            const own = await pool.query(
                `SELECT 1 FROM exams e JOIN exam_attempts a ON a.exam_id = e.id
                 WHERE e.instructor_id = $2 AND (
                   EXISTS (SELECT 1 FROM webcam_snapshots s WHERE s.attempt_id = a.id AND s.image_url = $1)
                   OR EXISTS (SELECT 1 FROM integrity_events i WHERE i.attempt_id = a.id
                              AND (i.metadata->>'evidenceUrl' = $1 OR i.metadata->>'audioUrl' = $1)))
                 LIMIT 1`,
                [url, t.userId]
            );
            if (!own.rows.length) return res.status(404).end();
        }
        next();
    } catch {
        res.status(401).end();
    }
}
