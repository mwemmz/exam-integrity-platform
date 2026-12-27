import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { pool } from '../../db';

import { authenticate } from '../../middleware/auth';
import { broadcastAttemptUpdate } from '../../realtime';
import { UPLOADS_DIR } from '../../config';
import fs from 'fs';
import path from 'path';

const router = Router();

const MAX_TAB_SWITCHES = 5;
const MAX_FULLSCREEN_EXIT_SECONDS = 30;
// Time spent in another window (side by side with a small exam window, or another app) and the number of
// separate times it happened. Generous, because a notification or a system dialog can also take focus.
const MAX_WINDOW_AWAY_SECONDS = 60;
const MAX_WINDOW_AWAY_TIMES = 5;
const MAX_FACE_MISSING_SECONDS = 90;
const MAX_MULTI_FACE_SECONDS = 30;

async function evaluateRules(attemptId: string | number): Promise<{ triggered: boolean; rule?: string }> {
    const attempt = await pool.query('SELECT status FROM exam_attempts WHERE id = $1', [attemptId]);
    if (!attempt.rows.length || attempt.rows[0].status !== 'in_progress') {
        return { triggered: false };
    }

    const events = await pool.query('SELECT event_type, metadata FROM integrity_events WHERE attempt_id = $1', [attemptId]);
    const rows = events.rows;

    const tabSwitches = rows.filter(e => e.event_type === 'tab_switch').length;
    if (tabSwitches > MAX_TAB_SWITCHES) {
        return { triggered: true, rule: `More than ${MAX_TAB_SWITCHES} tab switches` };
    }

    const windowAwayTimes = rows.filter(e => e.event_type === 'window_away').length;
    if (windowAwayTimes > MAX_WINDOW_AWAY_TIMES) {
        return { triggered: true, rule: `Left the exam window more than ${MAX_WINDOW_AWAY_TIMES} times` };
    }

    function sumSeconds(eventType: string): number {
        let total = 0;
        for (const e of rows) {
            if (e.event_type === eventType && e.metadata) {
                const meta = typeof e.metadata === 'string' ? JSON.parse(e.metadata) : e.metadata;
                total += Number(meta.seconds) || 0;
            }
        }
        return total;
    }

    const windowAwaySeconds = sumSeconds('window_away');
    if (windowAwaySeconds > MAX_WINDOW_AWAY_SECONDS) {
        return { triggered: true, rule: `Exam window left for more than ${MAX_WINDOW_AWAY_SECONDS} seconds in total` };
    }

    const fullscreenSeconds = sumSeconds('fullscreen_exit');
    if (fullscreenSeconds > MAX_FULLSCREEN_EXIT_SECONDS) {
        return { triggered: true, rule: `Full-screen exited for more than ${MAX_FULLSCREEN_EXIT_SECONDS} seconds in total` };
    }

    // A covered or blocked camera counts the same as "no face in view".
    const faceMissingSeconds = sumSeconds('face_missing') + sumSeconds('camera_blocked');
    if (faceMissingSeconds > MAX_FACE_MISSING_SECONDS) {
        return { triggered: true, rule: `No face detected for more than ${MAX_FACE_MISSING_SECONDS} seconds in total` };
    }

    const multiFaceSeconds = sumSeconds('multi_face');
    if (multiFaceSeconds > MAX_MULTI_FACE_SECONDS) {
        return { triggered: true, rule: `More than one person detected for more than ${MAX_MULTI_FACE_SECONDS} seconds in total` };
    }

    return { triggered: false };
}

const EVIDENCE_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/;
const MAX_EVIDENCE_BYTES = 1_500_000;
// Short audio clip saved with a voice flag (about 6 s of low-bitrate audio, so a few tens of KB).
const AUDIO_DATA_URL = /^data:audio\/(webm|mp4|ogg|mpeg|wav)(?:;codecs=[A-Za-z0-9.,=-]+)?;base64,([A-Za-z0-9+/=]+)$/;
const MAX_AUDIO_BYTES = 600_000;
const MAX_EVIDENCE_PER_ATTEMPT = 40;
const MAX_CLIPS_PER_ATTEMPT = 20;
const AUDIO_EXT: Record<string, string> = { webm: 'webm', mp4: 'm4a', ogg: 'ogg', mpeg: 'mp3', wav: 'wav' };

router.post('/:attemptId/event', authenticate, async (req: any, res: Response) => {
    const { eventType, metadata, evidenceBase64, audioBase64 } = req.body;
    const validEvents = ['tab_switch', 'fullscreen_exit', 'window_away', 'paste_blocked', 'face_missing', 'multi_face', 'phone_detected', 'voice_detected', 'gaze_away', 'camera_blocked', 'proctor_unavailable', 'second_monitor'];
    if (!validEvents.includes(eventType)) {
        return res.status(400).json({ error: 'Invalid event type' });
    }

    try {
        const owned = await pool.query('SELECT status FROM exam_attempts WHERE id = $1 AND student_id = $2', [req.params.attemptId, req.user.userId]);
        if (!owned.rows.length) return res.status(403).json({ error: 'Not your attempt' });
        if (owned.rows[0].status !== 'in_progress') return res.status(409).json({ error: 'Attempt is not in progress' });

        // Per-attempt caps on stored files so a misbehaving client cannot fill the disk. Events are still logged past the cap.
        const stored = await pool.query(
            `SELECT (SELECT COUNT(*)::int FROM webcam_snapshots WHERE attempt_id = $1 AND image_url LIKE '/uploads/evidence_%') AS images,
                    (SELECT COUNT(*)::int FROM integrity_events WHERE attempt_id = $1 AND metadata->>'audioUrl' IS NOT NULL) AS clips`,
            [req.params.attemptId]
        );
        const imagesFull = stored.rows[0].images >= MAX_EVIDENCE_PER_ATTEMPT;
        const clipsFull = stored.rows[0].clips >= MAX_CLIPS_PER_ATTEMPT;

        // Optional evidence frame captured by the browser at the moment of the flag.
        // Saved as a snapshot and linked to this event so the instructor sees *why* it was flagged.
        const meta: Record<string, unknown> = metadata && typeof metadata === 'object' ? { ...metadata } : {};
        const evidence = !imagesFull && typeof evidenceBase64 === 'string' ? EVIDENCE_DATA_URL.exec(evidenceBase64) : null;
        if (evidence) {
            const buffer = Buffer.from(evidence[1], 'base64');
            if (buffer.length <= MAX_EVIDENCE_BYTES) {
                try {
                    await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
                    const filename = `evidence_${Number(req.params.attemptId)}_${eventType}_${crypto.randomBytes(12).toString('hex')}.jpg`;
                    await fs.promises.writeFile(path.join(UPLOADS_DIR, filename), buffer);
                    meta.evidenceUrl = `/uploads/${filename}`;
                    await pool.query('INSERT INTO webcam_snapshots (attempt_id, image_url) VALUES ($1, $2)', [req.params.attemptId, meta.evidenceUrl]);
                } catch (e) {
                    console.warn('[integrity] could not store evidence frame', e);
                }
            }
        }

        // Optional short audio clip, only accepted with a voice flag. Stored beside the evidence frame.
        const audio = !clipsFull && eventType === 'voice_detected' && typeof audioBase64 === 'string' ? AUDIO_DATA_URL.exec(audioBase64) : null;
        if (audio) {
            const buffer = Buffer.from(audio[2], 'base64');
            if (buffer.length > 0 && buffer.length <= MAX_AUDIO_BYTES) {
                try {
                    await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
                    const filename = `voiceclip_${Number(req.params.attemptId)}_${crypto.randomBytes(12).toString('hex')}.${AUDIO_EXT[audio[1]]}`;
                    await fs.promises.writeFile(path.join(UPLOADS_DIR, filename), buffer);
                    meta.audioUrl = `/uploads/${filename}`;
                } catch (e) {
                    console.warn('[integrity] could not store voice clip', e);
                }
            }
        }

        await pool.query(
            'INSERT INTO integrity_events (attempt_id, event_type, metadata) VALUES ($1, $2, $3)',
            [req.params.attemptId, eventType, Object.keys(meta).length ? JSON.stringify(meta) : null]
        );

        const evaluation = await evaluateRules(req.params.attemptId);
        if (evaluation.triggered && evaluation.rule) {
            const pol = await pool.query(
                'SELECT e.proctoring_policy FROM exams e JOIN exam_attempts a ON a.exam_id = e.id WHERE a.id = $1',
                [req.params.attemptId]
            );
            if (pol.rows[0]?.proctoring_policy === 'flag_only') {
                // Human-in-the-loop: do not end the exam, queue it for instructor review (once per rule).
                const already = await pool.query(
                    "SELECT 1 FROM integrity_events WHERE attempt_id = $1 AND event_type = 'policy_flagged' AND metadata->>'rule' = $2",
                    [req.params.attemptId, evaluation.rule]
                );
                if (!already.rows.length) {
                    await pool.query('UPDATE exam_attempts SET flagged_for_review = TRUE WHERE id = $1', [req.params.attemptId]);
                    await pool.query(
                        'INSERT INTO integrity_events (attempt_id, event_type, metadata) VALUES ($1, $2, $3)',
                        [req.params.attemptId, 'policy_flagged', JSON.stringify({ rule: evaluation.rule })]
                    );
                }
                const ex = await pool.query('SELECT exam_id FROM exam_attempts WHERE id = $1', [req.params.attemptId]);
                if (ex.rows.length) await broadcastAttemptUpdate(ex.rows[0].exam_id, req.params.attemptId);
                return res.status(201).json({ message: 'Event logged', autoSubmitted: false, flagged: true });
            }

            await pool.query(
                "UPDATE exam_attempts SET status = 'auto_submitted', submitted_at = NOW() WHERE id = $1 AND status = 'in_progress'",
                [req.params.attemptId]
            );
            await pool.query(
                'INSERT INTO integrity_events (attempt_id, event_type, metadata) VALUES ($1, $2, $3)',
                [req.params.attemptId, 'auto_submit_triggered', JSON.stringify({ rule: evaluation.rule })]
            );
            const examRow = await pool.query('SELECT exam_id FROM exam_attempts WHERE id = $1', [req.params.attemptId]);
            if (examRow.rows.length) await broadcastAttemptUpdate(examRow.rows[0].exam_id, req.params.attemptId);
            return res.status(200).json({ autoSubmitted: true, rule: evaluation.rule });
        }

        const examRow = await pool.query('SELECT exam_id FROM exam_attempts WHERE id = $1', [req.params.attemptId]);
        if (examRow.rows.length) await broadcastAttemptUpdate(examRow.rows[0].exam_id, req.params.attemptId);

        res.status(201).json({ message: 'Event logged', autoSubmitted: false });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to log event' });
    }
});

export default router;
