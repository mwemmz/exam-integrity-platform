import { Router, Request, Response } from 'express';
import { pool } from '../db';

import { authenticate } from '../middleware/auth';

const router = Router();

router.get('/users', authenticate, async (req: any, res: Response) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Unauthorized' });
    try {
        const result = await pool.query(
            `SELECT u.id, u.name, u.email, u.role, i.name AS institution
             FROM users u LEFT JOIN institutions i ON u.institution_id = i.id
             ORDER BY u.id`
        );
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

router.get('/institutions', authenticate, async (req: any, res: Response) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Unauthorized' });
    try {
        const result = await pool.query('SELECT id, name FROM institutions ORDER BY id');
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch institutions' });
    }
});

const isAdmin = (req: any, res: Response): boolean => {
    if (req.user.role !== 'admin') { res.status(403).json({ error: 'Unauthorized' }); return false; }
    return true;
};

// All exams with their owner and how many attempts exist, so an admin can unpublish or remove one.
router.get('/exams', authenticate, async (req: any, res: Response) => {
    if (!isAdmin(req, res)) return;
    try {
        const result = await pool.query(
            `SELECT e.id, e.title, e.published, u.name AS instructor,
                    (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id) AS attempts,
                    (SELECT COUNT(*) FROM exam_attempts a WHERE a.exam_id = e.id AND a.status = 'in_progress') AS in_progress
             FROM exams e LEFT JOIN users u ON u.id = e.instructor_id
             ORDER BY e.id DESC`
        );
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch exams' });
    }
});

// Publish or unpublish. Unpublishing while a student is mid-exam would cut them off, so it needs force.
router.post('/exams/:id/publish', authenticate, async (req: any, res: Response) => {
    if (!isAdmin(req, res)) return;
    try {
        const published = req.body?.published === true;
        if (!published && req.body?.force !== true) {
            const live = await pool.query("SELECT COUNT(*) AS n FROM exam_attempts WHERE exam_id = $1 AND status = 'in_progress'", [req.params.id]);
            if (Number(live.rows[0].n) > 0) {
                return res.status(409).json({ error: `${live.rows[0].n} student(s) are sitting this exam right now. Unpublishing will cut them off.`, needsForce: true });
            }
        }
        const r = await pool.query('UPDATE exams SET published = $1 WHERE id = $2 RETURNING id, published', [published, req.params.id]);
        if (!r.rows.length) return res.status(404).json({ error: 'Exam not found' });
        res.json(r.rows[0]);
    } catch (error) {
        res.status(500).json({ error: 'Failed to update exam' });
    }
});

// An exam nobody has attempted can be removed. One with attempts must be unpublished instead, so results are kept.
router.delete('/exams/:id', authenticate, async (req: any, res: Response) => {
    if (!isAdmin(req, res)) return;
    const c = await pool.connect();
    try {
        await c.query('BEGIN');
        const n = await c.query('SELECT COUNT(*) AS n FROM exam_attempts WHERE exam_id = $1', [req.params.id]);
        if (Number(n.rows[0].n) > 0) {
            await c.query('ROLLBACK');
            return res.status(409).json({ error: 'This exam has attempts. Unpublish it instead so the results are kept.' });
        }
        await c.query('DELETE FROM questions WHERE exam_id = $1', [req.params.id]);
        const r = await c.query('DELETE FROM exams WHERE id = $1 RETURNING id', [req.params.id]);
        await c.query('COMMIT');
        if (!r.rows.length) return res.status(404).json({ error: 'Exam not found' });
        res.json({ deleted: r.rows[0].id });
    } catch (error) {
        await c.query('ROLLBACK').catch(() => {});
        res.status(500).json({ error: 'Failed to delete exam' });
    } finally {
        c.release();
    }
});

// Permanently delete an account. A student's attempts, answers, flags and snapshot records go with it.
// Refused for: yourself, the last admin, and an instructor who still owns exams.
router.delete('/users/:id', authenticate, async (req: any, res: Response) => {
    if (!isAdmin(req, res)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Bad user id' });
    if (id === req.user.userId) return res.status(400).json({ error: 'You cannot delete your own account.' });
    const c = await pool.connect();
    try {
        await c.query('BEGIN');
        const u = await c.query('SELECT id, role, email FROM users WHERE id = $1 FOR UPDATE', [id]);
        if (!u.rows.length) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'User not found' }); }
        const role = u.rows[0].role;
        if (role === 'admin') {
            const others = await c.query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id <> $1", [id]);
            if (Number(others.rows[0].n) === 0) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'This is the last admin account.' }); }
        }
        const owned = await c.query('SELECT COUNT(*) AS n FROM exams WHERE instructor_id = $1', [id]);
        if (Number(owned.rows[0].n) > 0) {
            await c.query('ROLLBACK');
            return res.status(409).json({ error: `This account owns ${owned.rows[0].n} exam(s). Unpublish or delete them first.` });
        }
        // The user's own attempts and everything hanging off them.
        const att = "(SELECT id FROM exam_attempts WHERE student_id = $1)";
        await c.query(`DELETE FROM answers WHERE attempt_id IN ${att}`, [id]);
        await c.query(`DELETE FROM integrity_events WHERE attempt_id IN ${att}`, [id]);
        await c.query(`DELETE FROM webcam_snapshots WHERE attempt_id IN ${att}`, [id]);
        await c.query('DELETE FROM exam_attempts WHERE student_id = $1', [id]);
        // Things this user wrote or reviewed as an instructor or admin.
        await c.query('UPDATE exam_attempts SET reviewed_by = NULL WHERE reviewed_by = $1', [id]);
        await c.query('DELETE FROM attempt_notes WHERE instructor_id = $1', [id]);
        await c.query('DELETE FROM exam_messages WHERE instructor_id = $1 OR student_id = $1', [id]);
        await c.query('DELETE FROM question_bank WHERE instructor_id = $1', [id]);
        await c.query('DELETE FROM users WHERE id = $1', [id]);
        await c.query('COMMIT');
        res.json({ deleted: id, email: u.rows[0].email });
    } catch (error) {
        await c.query('ROLLBACK').catch(() => {});
        console.error(error);
        res.status(500).json({ error: 'Failed to delete user' });
    } finally {
        c.release();
    }
});

export default router;
