import { Request } from 'express';
import { pool } from '../../db';
import { broadcastAttemptUpdate } from '../../realtime';

// Masks the last part of an address so the instructor sees "same network or not" without a full address in the log.
function mask(ip: string): string {
    if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + ':…';
    return ip.split('.').slice(0, 3).join('.') + '.x';
}

/**
 * Called whenever an in-progress attempt talks to the server. Notes the browser (X-Device-Id) and network the attempt
 * is running from and records an event when either changes. Events are flags for a human to review, never an automatic
 * penalty: a phone can change network and a student's laptop can die and be replaced.
 */
export async function noteSession(req: Request, attemptId: number | string): Promise<void> {
    try {
        const raw = String(req.headers['x-device-id'] || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
        const ip = String(req.ip || '').replace(/^::ffff:/, '').slice(0, 64);
        if (!raw && !ip) return;
        const r = await pool.query('SELECT device_id, last_ip FROM exam_attempts WHERE id = $1', [attemptId]);
        if (!r.rows.length) return;
        const { device_id, last_ip } = r.rows[0];
        const events: Array<[string, object]> = [];
        if (raw && device_id && raw !== device_id) events.push(['second_device', { previous: device_id.slice(0, 6), now: raw.slice(0, 6) }]);
        if (ip && last_ip && ip !== last_ip) events.push(['network_changed', { from: mask(last_ip), to: mask(ip) }]);
        if ((raw && raw !== device_id) || (ip && ip !== last_ip)) {
            await pool.query('UPDATE exam_attempts SET device_id = COALESCE($2, device_id), last_ip = COALESCE($3, last_ip) WHERE id = $1', [attemptId, raw || null, ip || null]);
        }
        for (const [type, meta] of events) {
            await pool.query('INSERT INTO integrity_events (attempt_id, event_type, metadata) VALUES ($1, $2, $3)', [attemptId, type, JSON.stringify(meta)]);
        }
        if (events.length) {
            const ex = await pool.query('SELECT exam_id FROM exam_attempts WHERE id = $1', [attemptId]);
            if (ex.rows.length) await broadcastAttemptUpdate(ex.rows[0].exam_id, attemptId);
        }
    } catch { /* never block an exam on this */ }
}
