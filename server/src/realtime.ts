import { corsOptions } from './cors';
import { Server, Socket } from 'socket.io';
import http from 'http';
import jwt from 'jsonwebtoken';
import { pool } from './db';

let io: Server | null = null;

import { JWT_SECRET } from './config';

export function initRealtime(server: http.Server): Server {
    io = new Server(server, { cors: corsOptions, transports: ['websocket', 'polling'] });

    io.use((socket, next) => {
        try {
            const token = (socket.handshake.auth && (socket.handshake.auth as any).token) ||
                (socket.handshake.query.token as string);
            if (token) {
                const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as { userId: number; role: string };
                (socket as any).data.user = decoded;
            }
        } catch {
            // unauthenticated sockets are allowed but get no rooms
        }
        next();
    });

    io.on('connection', (socket: Socket) => {
        const user = (socket as any).data.user;
        if (user) {
            socket.join(`user:${user.userId}`);
            socket.join(`role:${user.role}`);
            // A room carries messages and, for staff, other students' names, emails and flag counts, so joining is
            // checked against the database: students only for an exam they can see or have started, instructors
            // only for their own exams, admins for any. Anything else is ignored.
            // ---- Live monitoring -------------------------------------------------------------------------------
            // Frames are relayed, never stored. A student can only send for their own in-progress attempt, and only
            // staff of that exam receive them. Calls (spot-checks) are set up by staff and relayed one-to-one.
            let frameOk = 0;          // when the attempt was last verified
            let frameAttempt = 0;
            let lastFrameAt = 0;
            socket.on('live_frame', async (p: { examId?: number; attemptId?: number; image?: string }) => {
                try {
                    if (user.role !== 'student' || !p) return;
                    const examId = Number(p.examId), attemptId = Number(p.attemptId);
                    if (!Number.isInteger(examId) || !Number.isInteger(attemptId)) return;
                    if (typeof p.image !== 'string' || p.image.length > 80_000 || !p.image.startsWith('data:image/jpeg;base64,')) return;
                    const now = Date.now();
                    if (now - lastFrameAt < 4000) return; // at most one frame every 4 seconds
                    lastFrameAt = now;
                    if (frameAttempt !== attemptId || now - frameOk > 30_000) {
                        const ok = await pool.query(
                            "SELECT 1 FROM exam_attempts WHERE id = $1 AND exam_id = $2 AND student_id = $3 AND status = 'in_progress'",
                            [attemptId, examId, user.userId]
                        );
                        if (!ok.rows.length) return;
                        frameAttempt = attemptId; frameOk = now;
                    }
                    io?.to(`exam:${examId}:staff`).emit('live_frame', { studentId: user.userId, attemptId, image: p.image, at: now });
                } catch { /* best effort */ }
            });

            // Staff asks one student to open a live call. Only staff in that exam's staff room may ask.
            socket.on('spot_request', (p: { examId?: number; studentId?: number }) => {
                const examId = Number(p?.examId), studentId = Number(p?.studentId);
                if (!Number.isInteger(examId) || !Number.isInteger(studentId)) return;
                if (!socket.rooms.has(`exam:${examId}:staff`)) return;
                io?.to(`user:${studentId}`).emit('spot_request', { examId, staffSocket: socket.id, staffName: 'Your invigilator' });
            });
            // Call setup messages (offer, answer, ICE, hang-up) are relayed to one socket. Staff may signal their own
            // students; students may only answer a staff socket that asked them.
            const askedBy = new Set<string>();
            (socket as any).data.askedBy = askedBy;
            socket.on('spot_request_seen', (id: string) => { if (typeof id === 'string' && io?.sockets.sockets.get(id)?.rooms.size) askedBy.add(id); });
            socket.on('spot_signal', (p: { to?: string; data?: unknown }) => {
                if (!p || typeof p.to !== 'string' || !p.data) return;
                if (JSON.stringify(p.data).length > 20_000) return;
                if (user.role === 'student' && !askedBy.has(p.to)) return;
                if (user.role !== 'student' && user.role !== 'instructor' && user.role !== 'admin') return;
                const target = io?.sockets.sockets.get(p.to);
                if (!target) return;
                const tu = (target as any).data.user;
                // staff -> student, or student -> staff; never student -> student
                if (user.role === 'student' && tu?.role === 'student') return;
                if (user.role !== 'student' && !((target as any).data.askedBy as Set<string> | undefined)?.has(socket.id)) return; // staff only reach students who were asked by this socket
                io?.to(p.to).emit('spot_signal', { from: socket.id, data: p.data });
            });

            socket.on('join_exam_room', async (examId: string | number) => {
                try {
                    const id = Number(examId);
                    if (!Number.isInteger(id)) return;
                    if (user.role === 'admin') {
                        socket.join(`exam:${id}`);
                        socket.join(`exam:${id}:staff`);
                    } else if (user.role === 'instructor') {
                        const own = await pool.query('SELECT 1 FROM exams WHERE id = $1 AND instructor_id = $2', [id, user.userId]);
                        if (own.rows.length) {
                            socket.join(`exam:${id}`);
                            socket.join(`exam:${id}:staff`);
                        }
                    } else if (user.role === 'student') {
                        const ok = await pool.query(
                            `SELECT 1 FROM exams e WHERE e.id = $1 AND e.published = TRUE AND
                               (NOT EXISTS (SELECT 1 FROM exam_assignments WHERE exam_id = e.id)
                                OR EXISTS (SELECT 1 FROM exam_assignments xa JOIN student_group_members m ON m.group_id = xa.group_id
                                           WHERE xa.exam_id = e.id AND m.student_id = $2)
                                OR EXISTS (SELECT 1 FROM exam_attempts a WHERE a.exam_id = e.id AND a.student_id = $2))`,
                            [id, user.userId]
                        );
                        if (ok.rows.length) socket.join(`exam:${id}`);
                    }
                } catch {
                    // fail closed: no room joined
                }
            });
            socket.on('leave_exam_room', (examId: string | number) => {
                socket.leave(`exam:${examId}`);
            });
        }
    });

    return io;
}

export function getIO(): Server | null {
    return io;
}

export function emitToExam(examId: string | number, event: string, payload: unknown): void {
    io?.to(`exam:${examId}`).emit(event, payload);
}

/** For payloads that name students (live dashboard rows): only the exam's instructor and admins receive them. */
export function emitToExamStaff(examId: string | number, event: string, payload: unknown): void {
    io?.to(`exam:${examId}:staff`).emit(event, payload);
}

export interface LiveAttemptPayload {
    attemptId: number | null;
    status: string | null;
    remainingSeconds: number;
    integrityCount: number;
    flagged: boolean;
    studentId: number;
    studentName: string;
    studentEmail: string;
    endTime: string | null;
}

export async function fetchLiveAttempt(examId: string | number, attemptId: string | number): Promise<LiveAttemptPayload | null> {
    const result = await pool.query(
        `SELECT u.id AS student_id, u.name AS student_name, u.email AS student_email,
                a.id AS attempt_id, a.status, a.end_time, a.flagged_for_review
         FROM exam_attempts a JOIN users u ON a.student_id = u.id
         WHERE a.id = $1 AND a.exam_id = $2`,
        [attemptId, examId]
    );
    if (!result.rows.length) return null;
    const r = result.rows[0];
    return {
        attemptId: r.attempt_id,
        status: r.status,
        remainingSeconds: r.status === 'in_progress' && r.end_time
            ? Math.max(0, Math.round((new Date(r.end_time).getTime() - Date.now()) / 1000))
            : 0,
        integrityCount: 0,
        flagged: !!r.flagged_for_review,
        studentId: r.student_id,
        studentName: r.student_name,
        studentEmail: r.student_email,
        endTime: r.end_time
    };
}

export async function broadcastAttemptUpdate(examId: string | number, attemptId: string | number): Promise<void> {
    try {
        const live = await fetchLiveAttempt(examId, attemptId);
        const count = await pool.query('SELECT COUNT(*)::int AS n FROM integrity_events WHERE attempt_id = $1', [attemptId]);
        if (live) {
            live.integrityCount = count.rows[0].n;
            emitToExamStaff(examId, 'attempt_update', live);
        }
    } catch {
        // best-effort realtime push
    }
}