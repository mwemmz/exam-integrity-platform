import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, getAuthUser } from '../../lib/api';
import { startProctoring, type ProctorStatus } from '../../lib/proctor';
import { startLiveMonitor } from '../../lib/liveMonitor';
import { shuffled, optionOrder } from '../../lib/shuffle';
import { eventLabel } from '../../lib/flagLabels';
import { createFlagQueue, type SendResult, type QueuedFlag } from '../../lib/flagQueue';
import { isOnline, loadAnswers, persistAnswers, clearAnswers, loadDirty, persistDirty, clearDirty } from '../../lib/offline';
import { getSocket, joinExamRoom, leaveExamRoom } from '../../lib/socket';
import type { ExamMessagePayload, TimeExtendedPayload, AttemptUpdatePayload } from '../../lib/socket';

// How often a webcam frame is saved for the instructor during a sitting (kept modest so storage stays small).
const SNAPSHOT_INTERVAL_MS = 30000;

interface Question {
    id: number;
    type: string;
    prompt: string;
    points: number;
    options?: string[] | null;
}

interface StatusResp {
    status: string;
    started_at: string | null;
    end_time: string | null;
    time_limit_minutes: number | null;
    auto_submit_reason?: { rule?: string } | null;
}

function fmt(s: number): string {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

export default function ExamPage() {
    const { attemptId = '', examId = '' } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const webcamEnabled = !!(location.state as { webcamEnabled?: boolean } | null)?.webcamEnabled;
    const audioEnabled = !!(location.state as { audioEnabled?: boolean } | null)?.audioEnabled;

    const [questions, setQuestions] = useState<Question[]>([]);
    const [answers, setAnswers] = useState<Record<number, string>>(() => loadAnswers(attemptId));
    const [phase, setPhase] = useState<'loading' | 'active' | 'locked'>('loading');
    const [autoReason, setAutoReason] = useState('');
    const [remaining, setRemaining] = useState(0);
    const [error, setError] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [online, setOnline] = useState(() => isOnline());
    const [submitError, setSubmitError] = useState('');
    const [proctorStatus, setProctorStatus] = useState<'idle' | 'loading' | 'ready' | 'limited' | 'error'>('idle');
    const [proctorNote, setProctorNote] = useState('');
    const [banner, setBanner] = useState('');
    const [spotCheck, setSpotCheck] = useState(false);
    const [randomized, setRandomized] = useState(false);
    const [flagToast, setFlagToast] = useState('');
    const [pendingFlags, setPendingFlags] = useState(0);
    const flagQueue = useMemo(() => {
        const store = (() => { try { return window.localStorage; } catch { return null; } })();
        const mem = new Map<string, string>();
        return createFlagQueue(store ?? { getItem: k => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); }, removeItem: k => { mem.delete(k); } }, String(attemptId));
    }, [attemptId]);
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const answersRef = useRef(answers);
    const dirtyRef = useRef<Set<number>>(loadDirty(attemptId));
    const phaseRef = useRef(phase);
    const deadlineRef = useRef<number | null>(null);
    const fsExitAtRef = useRef<number | null>(null);
    const [awayReason, setAwayReason] = useState<'' | 'fullscreen' | 'small' | 'focus'>('');
    const fsUnavailableRef = useRef(false);
    const awaySinceRef = useRef<{ at: number; reason: 'small' | 'focus' } | null>(null);
    const submittedRef = useRef(false);

    useEffect(() => { answersRef.current = answers; }, [answers]);
    useEffect(() => { phaseRef.current = phase; }, [phase]);

    const lockExam = useCallback((reason: string) => {
        setAutoReason(reason);
        setPhase('locked');
        document.exitFullscreen().catch(() => {});
    }, []);

    const logEvent = useCallback(async (eventType: string, metadata?: Record<string, unknown>, evidenceBase64?: string, audioBase64?: string) => {
        if (phaseRef.current !== 'active' || submittedRef.current) return;
        if (!isOnline()) {
            flagQueue.enqueue({ eventType, metadata, evidenceBase64, audioBase64 });
            setPendingFlags(flagQueue.size());
            return;
        }
        const post = (type: string, meta?: Record<string, unknown>) =>
            api<{ autoSubmitted: boolean; rule?: string }>(
                `/api/integrity/${attemptId}/event`,
                { method: 'POST', body: { eventType: type, metadata: meta, evidenceBase64, audioBase64 } }
            );

        // Retry transient failures (server waking up, network blip) so a flag is not silently lost.
        const delays = [0, 2000, 5000, 10000];
        let type = eventType;
        let meta = metadata;
        for (let i = 0; i < delays.length; i++) {
            if (delays[i]) await new Promise(r => setTimeout(r, delays[i]));
            if (phaseRef.current !== 'active') return;
            try {
                const res = await post(type, meta);
                if (res.autoSubmitted) lockExam(res.rule || 'Integrity rules were violated');
                return;
            } catch (err) {
                if (err instanceof ApiError && err.status === 400) {
                    // The server does not know this event type (older server build still running).
                    // A covered camera is recorded as a missing face instead of being dropped.
                    if (type === 'camera_blocked') { type = 'face_missing'; meta = { ...metadata, detail: 'camera covered or blocked' }; continue; }
                    return;
                }
                if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return;
                // 409: the attempt is no longer in progress (already submitted or auto-submitted), so there is nothing to retry.
                if (err instanceof ApiError && err.status === 409) return;
            }
        }
        // Still failing after the retries: keep the flag on this device and send it when the connection is back.
        flagQueue.enqueue({ eventType, metadata, evidenceBase64, audioBase64 });
        setPendingFlags(flagQueue.size());
    }, [attemptId, lockExam, flagQueue]);

    const flushingFlags = useRef<Promise<boolean> | null>(null);
    const flushFlags = useCallback((): Promise<boolean> => {
        // One flush at a time: the reconnect event, the 15-second timer and Submit can all fire together.
        if (flushingFlags.current) return flushingFlags.current;
        const run = (async (): Promise<boolean> => {
            try { return await flushFlagsOnce(); } finally { flushingFlags.current = null; }
        })();
        flushingFlags.current = run;
        return run;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attemptId, lockExam, flagQueue]);

    const flushFlagsOnce = useCallback(async (): Promise<boolean> => {
        if (!isOnline() || flagQueue.size() === 0) return flagQueue.size() === 0;
        const send = async (f: QueuedFlag, delaySeconds: number): Promise<SendResult> => {
            try {
                const res = await api<{ autoSubmitted: boolean; rule?: string }>(
                    `/api/integrity/${attemptId}/event`,
                    { method: 'POST', body: { eventType: f.eventType, metadata: { ...f.metadata, occurredAt: f.occurredAt, delayedSeconds: delaySeconds, replayed: true }, evidenceBase64: f.evidenceBase64, audioBase64: f.audioBase64 } }
                );
                if (res.autoSubmitted) lockExam(res.rule || 'Integrity rules were violated');
                return 'sent';
            } catch (err) {
                if (err instanceof ApiError && [400, 401, 403, 409].includes(err.status)) return 'drop';
                return 'retry';
            }
        };
        const r = await flagQueue.drain(send);
        setPendingFlags(r.left);
        return r.left === 0;
    }, [attemptId, lockExam, flagQueue]);

    const announceFlag = useCallback((type: string, metadata?: Record<string, unknown>) => {
        const labels: Record<string, string> = {
            face_missing: 'No face detected',
            multi_face: 'More than one person detected',
            phone_detected: eventLabel('phone_detected', metadata),
            voice_detected: 'Voice or loud noise detected',
            gaze_away: 'Looking away from the screen',
            camera_blocked: 'Camera is covered or blocked'
        };
        setFlagToast(labels[type] || 'Integrity flag');
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setFlagToast(''), 8000);
    }, []);

    const flushSaves = useCallback(async (): Promise<boolean> => {
        if (!isOnline()) return false;
        let ok = true;
        for (const qid of Array.from(dirtyRef.current)) {
            dirtyRef.current.delete(qid);
            try {
                await api(`/api/attempts/${attemptId}/answer`, {
                    method: 'POST',
                    body: { questionId: qid, responseText: answersRef.current[qid] ?? '' }
                });
            } catch {
                dirtyRef.current.add(qid);
                ok = false;
            }
        }
        persistDirty(attemptId, dirtyRef.current);
        return ok;
    }, [attemptId]);

    const submitExam = useCallback(async () => {
        if (submittedRef.current) return;
        if (!isOnline()) {
            setSubmitting(false);
            setSubmitError("You're offline — your answers are saved on this device. Reconnect and press Submit again.");
            return;
        }
        submittedRef.current = true;
        setSubmitting(true);
        setSubmitError('');
        const flushed = (await flushSaves()) && (await flushFlags());
        if (!flushed) {
            submittedRef.current = false;
            setSubmitting(false);
            setSubmitError('Could not sync all answers to the server yet. Reconnect and press Submit again.');
            return;
        }
        try {
            await api(`/api/attempts/${attemptId}/submit`, { method: 'POST' });
            clearAnswers(attemptId);
            clearDirty(attemptId);
        } catch {
            // already submitted (e.g. by rule engine)
        }
        document.exitFullscreen().catch(() => {});
        navigate(`/results/${attemptId}`);
    }, [attemptId, navigate, flushSaves, flushFlags]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const st = await api<StatusResp>(`/api/attempts/${attemptId}/status`);
                if (st.status !== 'in_progress') {
                    lockExam(
                        st.status === 'auto_submitted'
                            ? (st.auto_submit_reason?.rule || 'Integrity rules were violated')
                            : 'This attempt was already submitted'
                    );
                    return;
                }
                if (st.started_at) {
                    const limitMs = (st.time_limit_minutes || 0) * 60000;
                    const end = st.end_time
                        ? new Date(st.end_time).getTime()
                        : new Date(st.started_at).getTime() + limitMs;
                    deadlineRef.current = end;
                    setRemaining(Math.max(0, Math.round((end - Date.now()) / 1000)));
                }
                const qs0 = await api<Question[]>(`/api/exams/${examId}/questions`);
                // Different paper per student: question order is shuffled per attempt when the exam asks for it.
                const exInfo = await api<{ randomize_order?: boolean }>(`/api/exams/${examId}`).catch(() => ({ randomize_order: false }));
                const qs = exInfo.randomize_order ? shuffled(qs0, Number(attemptId) || 1) : qs0;
                if (!cancelled) {
                    setRandomized(!!exInfo.randomize_order);
                    setQuestions(qs);
                    setPhase('active');
                }
            } catch (err) {
                if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load exam');
            }
        })();
        return () => { cancelled = true; };
    }, [attemptId, examId, lockExam]);

    useEffect(() => {
        const iv = setInterval(() => {
            if (deadlineRef.current) setRemaining(Math.max(0, Math.round((deadlineRef.current - Date.now()) / 1000)));
        }, 1000);
        return () => clearInterval(iv);
    }, []);

    useEffect(() => {
        if (deadlineRef.current && remaining <= 0 && phaseRef.current === 'active' && !submittedRef.current) {
            void submitExam();
        }
    }, [remaining, submitExam]);

    useEffect(() => {
        const iv = setInterval(async () => {
            if (phaseRef.current !== 'active') return;
            try {
                const st = await api<StatusResp>(`/api/attempts/${attemptId}/status`);
                setOnline(true);
                if (st.status === 'auto_submitted') lockExam(st.auto_submit_reason?.rule || 'Too many integrity violations');
                else if (st.status !== 'in_progress') lockExam('This attempt was already submitted');
            } catch {
                setOnline(false);
                // ignore polling errors
            }
        }, 8000);
        return () => clearInterval(iv);
    }, [attemptId, lockExam]);

    useEffect(() => {
        const onConn = () => setOnline(isOnline());
        window.addEventListener('online', onConn);
        window.addEventListener('offline', onConn);
        return () => {
            window.removeEventListener('online', onConn);
            window.removeEventListener('offline', onConn);
        };
    }, []);

    useEffect(() => {
        const me = getAuthUser();
        const socket = getSocket();
        if (!me || !socket) return;
        joinExamRoom(examId);
        const onMsg = (p: ExamMessagePayload) => {
            if (p.studentId !== null && p.studentId !== me.userId) return;
            setBanner(p.message);
        };
        const onExtend = (p: TimeExtendedPayload) => {
            if (p.attemptId !== Number(attemptId)) return;
            const end = new Date(p.endTime).getTime();
            deadlineRef.current = end;
            setRemaining(Math.max(0, Math.round((end - Date.now()) / 1000)));
        };
        const onUpdate = (p: AttemptUpdatePayload) => {
            if (p.attemptId !== Number(attemptId)) return;
            if (p.reopened && p.endTime && phaseRef.current === 'locked') {
                deadlineRef.current = new Date(p.endTime).getTime();
                setRemaining(Math.max(0, Math.round((deadlineRef.current - Date.now()) / 1000)));
                setBanner("Your instructor has reopened this exam — you can continue where you left off.");
                setAutoReason('');
                setPhase('active');
                void document.documentElement.requestFullscreen().catch(() => {});
            }
        };
        socket.on('exam_message', onMsg);
        socket.on('time_extended', onExtend);
        socket.on('attempt_update', onUpdate);
        return () => {
            leaveExamRoom(examId);
            socket.off('exam_message', onMsg);
            socket.off('time_extended', onExtend);
            socket.off('attempt_update', onUpdate);
        };
    }, [examId, attemptId]);

    useEffect(() => {
        if (!online || phaseRef.current !== 'active') return;
        if (deadlineRef.current && Date.now() >= deadlineRef.current && !submittedRef.current) {
            void submitExam();
        } else {
            void flushSaves();
            void flushFlags();
        }
    }, [online, flushSaves, flushFlags, submitExam]);

    useEffect(() => {
        const iv = setInterval(() => {
            if (phaseRef.current === 'active') { void flushSaves(); void flushFlags(); }
        }, 15000);
        return () => clearInterval(iv);
    }, [flushSaves, flushFlags]);

    useEffect(() => {
        const onVis = () => {
            if (document.hidden) {
                void logEvent('tab_switch');
                void flushSaves();
            }
        };
        const onFs = () => {
            if (!document.fullscreenElement) {
                fsExitAtRef.current = Date.now();
            } else if (fsExitAtRef.current !== null) {
                const seconds = Math.round((Date.now() - fsExitAtRef.current) / 1000);
                fsExitAtRef.current = null;
                void logEvent('fullscreen_exit', { seconds });
            }
        };
        document.addEventListener('visibilitychange', onVis);
        document.addEventListener('fullscreenchange', onFs);
        return () => {
            document.removeEventListener('visibilitychange', onVis);
            document.removeEventListener('fullscreenchange', onFs);
            if (fsExitAtRef.current !== null) {
                const seconds = Math.round((Date.now() - fsExitAtRef.current) / 1000);
                fsExitAtRef.current = null;
                void logEvent('fullscreen_exit', { seconds });
            }
        };
    }, [logEvent, flushSaves]);

    // Side-by-side cheating: the student leaves full screen, shrinks the exam window and keeps another browser
    // window beside it. The exam is covered until the student is back in full screen and in this window, and
    // every time away (with how long) is recorded for the instructor. Tab switches are handled above.
    useEffect(() => {
        if (phase !== 'active') { setAwayReason(''); return; }
        const canFullscreen = typeof document.documentElement.requestFullscreen === 'function';
        const isSmall = () => window.innerWidth < screen.availWidth * 0.85 || window.innerHeight < screen.availHeight * 0.8;
        let blurTimer: ReturnType<typeof setTimeout> | null = null;
        const settle = (reason: '' | 'fullscreen' | 'small' | 'focus') => {
            const tracked = reason === 'small' || reason === 'focus' ? reason : null;
            const open = awaySinceRef.current;
            if (open && (!tracked || tracked !== open.reason)) {
                const seconds = Math.max(1, Math.round((Date.now() - open.at) / 1000));
                awaySinceRef.current = null;
                void logEvent('window_away', { reason: open.reason, seconds, detail: open.reason === 'small' ? 'exam window was made small' : 'another window had focus' });
            }
            if (tracked && !awaySinceRef.current) awaySinceRef.current = { at: Date.now(), reason: tracked };
            setAwayReason(reason);
        };
        const evaluate = () => {
            if (phaseRef.current !== 'active') return;
            if (canFullscreen && !fsUnavailableRef.current && !document.fullscreenElement) {
                // Full-screen exits are timed and reported by the handler above.
                settle('fullscreen');
            } else if (!document.hidden && isSmall() && (fsUnavailableRef.current || !canFullscreen) && !(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)) {
                settle('small');
            } else if (!document.hidden && !document.hasFocus()) {
                settle('focus');
            } else {
                settle('');
            }
        };
        const onBlur = () => {
            // Ignore the brief focus loss of a tab switch (handled by visibilitychange) or a system pop-up.
            if (blurTimer) clearTimeout(blurTimer);
            blurTimer = setTimeout(evaluate, 1500);
        };
        const onBack = () => { if (blurTimer) clearTimeout(blurTimer); evaluate(); };
        window.addEventListener('blur', onBlur);
        window.addEventListener('focus', onBack);
        window.addEventListener('resize', onBack);
        document.addEventListener('fullscreenchange', onBack);
        const iv = setInterval(evaluate, 2000);
        evaluate();
        return () => {
            if (blurTimer) clearTimeout(blurTimer);
            window.removeEventListener('blur', onBlur);
            window.removeEventListener('focus', onBack);
            window.removeEventListener('resize', onBack);
            document.removeEventListener('fullscreenchange', onBack);
            clearInterval(iv);
            settle('');
        };
    }, [phase, logEvent]);

    const returnToExam = async () => {
        window.focus();
        if (!document.fullscreenElement && typeof document.documentElement.requestFullscreen === 'function') {
            try {
                await document.documentElement.requestFullscreen();
            } catch {
                // Full screen is refused here (for example inside an embedded Moodle frame): the exam goes on
                // without it, but a small window or another window in focus still covers the questions.
                fsUnavailableRef.current = true;
            }
        }
        setAwayReason('');
    };

    // Once the exam is over (submitted or auto-submitted) the camera and microphone are released immediately,
    // even though this screen stays up to show the result.
    const examOver = phase === 'locked';

    useEffect(() => {
        if (examOver) return;
        if (!webcamEnabled && !audioEnabled) return;
        let cancelled = false;
        let mediaStream: MediaStream | null = null;
        let stopProctor: (() => void) | null = null;
        let stopLive: (() => void) | null = null;
        let snapIv: ReturnType<typeof setInterval> | null = null;
        let snapFirst: ReturnType<typeof setTimeout> | null = null;
        setProctorStatus('loading');

        navigator.mediaDevices.getUserMedia({ video: !!webcamEnabled, audio: !!audioEnabled })
            .then(async s => {
                if (cancelled) { s.getTracks().forEach(t => t.stop()); return; }
                mediaStream = s;
                const video = document.createElement('video');
                video.muted = true;
                video.playsInline = true;
                if (webcamEnabled) {
                    video.srcObject = s;
                    await video.play().catch(() => {});
                }
                // Live view starts with the camera, not after the face models finish loading.
                if (webcamEnabled) stopLive = startLiveMonitor({ examId, attemptId, video, stream: s, onSpotCheck: setSpotCheck });
                const reported = new Set<string>();
                stopProctor = await startProctoring({
                    videoStream: s,
                    audioStream: audioEnabled ? s : undefined,
                    onFlag: flag => { announceFlag(flag.type, flag.metadata); void logEvent(flag.type, flag.metadata, flag.evidence, flag.audio); },
                    onError: () => { /* keep monitoring degradable; status is reported via onStatus */ },
                    onStatus: (st: ProctorStatus) => {
                        if (cancelled) return;
                        const failed = (st.face === 'failed' ? 1 : 0) + (st.object === 'failed' ? 1 : 0);
                        const loading = st.face === 'loading' || st.object === 'loading';
                        setProctorStatus(failed === 2 ? 'error' : failed === 1 ? 'limited' : loading ? 'loading' : 'ready');
                        setProctorNote(st.detail || '');
                        // Tell the instructor (once per problem) when AI monitoring is not fully working for this student.
                        if (failed && st.detail && !reported.has(st.detail)) {
                            reported.add(st.detail);
                            void logEvent('proctor_unavailable', { detail: st.detail });
                        }
                    }
                });
                if (cancelled) return;
                if (webcamEnabled) {
                    // Constant snapshots: one frame at the start, then one every SNAPSHOT_INTERVAL_MS for the whole
                    // sitting, so the instructor has a continuous visual record and not only flagged moments.
                    const sendSnapshot = async () => {
                        if (cancelled || !video.videoWidth || !navigator.onLine) return;
                        const w = 480;
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = Math.round((video.videoHeight / video.videoWidth) * w);
                        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
                        try {
                            await api(`/api/snapshots/${attemptId}/snapshot`, {
                                method: 'POST',
                                body: { imageBase64: canvas.toDataURL('image/jpeg', 0.6) }
                            });
                        } catch {
                            // a missed snapshot is skipped; the next one is only SNAPSHOT_INTERVAL_MS away
                        }
                    };
                    snapFirst = setTimeout(() => void sendSnapshot(), 3000);
                    snapIv = setInterval(() => void sendSnapshot(), SNAPSHOT_INTERVAL_MS);
                }
            })
            .catch(() => {
                if (!cancelled) setProctorStatus('error');
            });

        return () => {
            cancelled = true;
            stopProctor?.();
            stopLive?.();
            setSpotCheck(false);
            if (snapIv) clearInterval(snapIv);
            if (snapFirst) clearTimeout(snapFirst);
            mediaStream?.getTracks().forEach(t => t.stop());
            setProctorStatus('idle');
        };
    }, [webcamEnabled, audioEnabled, attemptId, logEvent, announceFlag, examOver]);

    // A second (extended) monitor is flagged. Chrome and Edge report it without any prompt; other browsers say nothing.
    useEffect(() => {
        if (examOver || phase !== 'active') return;
        const scr = window.screen as Screen & EventTarget & { isExtended?: boolean };
        let lastLogged = 0;
        const check = () => {
            if (scr.isExtended === true && Date.now() - lastLogged > 60000) {
                lastLogged = Date.now();
                setFlagToast('A second screen is connected. Please disconnect it.');
                void logEvent('second_monitor', {});
            }
        };
        check();
        scr.addEventListener('change', check);
        const iv = setInterval(check, 15000);
        return () => { scr.removeEventListener('change', check); clearInterval(iv); };
    }, [examOver, phase, logEvent]);

    const updateAnswer = (qid: number, value: string) => {
        setAnswers(prev => {
            const next = { ...prev, [qid]: value };
            persistAnswers(attemptId, next);
            return next;
        });
        dirtyRef.current.add(qid);
        persistDirty(attemptId, dirtyRef.current);
    };

    const selectedFor = (qid: number): number[] => {
        try {
            const v = JSON.parse(answers[qid] || '[]');
            return Array.isArray(v) ? v : [];
        } catch {
            return [];
        }
    };

    const toggleMcq = (qid: number, idx: number) => {
        const cur = selectedFor(qid);
        const next = cur.includes(idx) ? cur.filter(i => i !== idx) : [...cur, idx];
        updateAnswer(qid, JSON.stringify(next));
    };

    if (phase === 'loading') {
        return <div className="p-8 text-muted">Loading exam…</div>;
    }

    if (phase === 'locked') {
        return (
            <div className="min-h-[70vh] flex items-center justify-center px-4">
                <div className={`glass-strong p-8 text-center border ${autoReason ? 'border-danger/40 bg-danger/10' : 'border-line'}`}>
                    <h1 className="text-[1.7rem] font-extrabold tracking-tight text-ink mb-2">
                        {autoReason ? 'Exam submitted automatically' : 'Exam submitted'}
                    </h1>
                    {autoReason && (
                        <p className="text-sm text-danger mb-4">Your exam was submitted automatically because {autoReason.toLowerCase()}.</p>
                    )}
                    <p className="text-sm text-muted mb-6">Your answers up to this point have been saved.</p>
                    <div className="flex gap-3 justify-center flex-wrap">
                        <Link to={`/results/${attemptId}`} className="btn-primary px-4 py-2 text-sm">View status</Link>
                        <Link to="/student" className="btn-light px-4 py-2 text-sm">Back to dashboard</Link>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div onContextMenu={e => e.preventDefault()} className="pb-28">
            {awayReason && (
                <div role="alertdialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/95 px-4 text-center">
                    <div className="glass-strong max-w-md p-8 border border-warm/40">
                        <h2 className="text-xl font-extrabold text-ink mb-2">
                            {awayReason === 'fullscreen' ? 'Return to full screen to continue' : awayReason === 'small' ? 'Make this window full size to continue' : 'Come back to this window to continue'}
                        </h2>
                        <p className="text-sm text-muted mb-5">
                            Your exam is hidden while it is not full screen and in front. Your timer keeps running, your answers are saved, and the time you spend away is recorded for your instructor.
                        </p>
                        <button type="button" onClick={() => void returnToExam()} className="btn-primary px-5 py-2.5 text-sm">
                            Continue exam
                        </button>
                    </div>
                </div>
            )}
            <div className="sticky top-0 z-10 bg-chrome/90 backdrop-blur-xl border-b border-chrome-ink/10 text-chrome-ink px-3 sm:px-6 py-3 flex items-center justify-between gap-2 shadow-lg shadow-black/25">
                <div className="text-sm min-w-0">
                    <span className="font-bold text-chrome-ink">Exam in progress</span>
                    {proctorStatus !== 'idle' && (
                        <span className={`ml-2 text-[11px] px-2 py-0.5 rounded-full font-semibold align-middle ${
                            proctorStatus === 'ready'
                                ? 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-300'
                                : proctorStatus === 'loading' || proctorStatus === 'limited'
                                    ? 'bg-amber-500/20 border border-amber-400/40 text-amber-300'
                                    : 'bg-white/5 border border-white/15 text-slate-300'
                        }`} title={`${proctorNote ? proctorNote + ' · ' : ''}build ${__BUILD_ID__}`}>
                            {proctorStatus === 'ready'
                                ? 'AI monitoring active'
                                : proctorStatus === 'loading'
                                    ? 'Starting AI monitoring…'
                                    : proctorStatus === 'limited'
                                        ? 'AI monitoring limited'
                                        : 'AI monitoring unavailable'}
                        </span>
                    )}
                    {pendingFlags > 0 && (
                        <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full font-semibold align-middle bg-red-500/20 border border-red-400/50 text-red-200" title="Saved on this device; they are sent when your connection returns">
                            {pendingFlags} flag{pendingFlags === 1 ? '' : 's'} waiting to sync
                        </span>
                    )}
                    {!online && (
                        <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full font-semibold align-middle bg-red-500/20 border border-red-400/50 text-red-200">Offline</span>
                    )}
                    <span className="ml-2 text-muted hidden md:inline">Tab switches and full-screen exits are being recorded</span>
                </div>
                <div className={`px-3 py-1.5 rounded-lg font-mono font-bold text-base sm:text-lg shrink-0 border ${remaining <= 60 ? 'bg-red-500/20 border-red-400/50 text-red-200 shadow-lg shadow-red-500/25' : 'bg-white/10 border-white/15 text-on-canvas'}`}>
                    {deadlineRef.current ? fmt(remaining) : '--:--'}
                </div>
            </div>

            <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5">
                {flagToast && (
                    <div role="status" className="max-w-3xl mt-3 mx-3 sm:mx-auto rounded-lg border border-warm/45 bg-warm/12 text-warm-ink px-3 py-2 text-sm font-semibold">
                        ⚠ {flagToast} — this is being recorded for your instructor.
                    </div>
                )}
                {spotCheck && (
                    <div role="status" className="text-sm bg-warm/12 border border-warm/40 text-warm-ink rounded-lg px-4 py-2.5 mb-2">
                        Your invigilator is watching your camera live right now. Stay in view and keep working.
                    </div>
                )}
                {banner && (
                    <div className="glass-strong px-4 py-3 border border-warm/50 flex items-center justify-between gap-3">
                        <p className="text-sm text-ink-2 font-medium min-w-0">Instructor: {banner}</p>
                        <button onClick={() => setBanner('')} className="shrink-0 text-muted hover:text-ink text-lg leading-none">×</button>
                    </div>
                )}
                {error && <div className="text-sm text-danger bg-danger/8 border border-danger/25 rounded-lg px-3 py-2">{error}</div>}

                {!online && (
                    <div className="text-sm text-warm-ink bg-warm/15 border border-warm/45 rounded-lg px-4 py-3">
                        You're offline — answers and integrity records are saved on this device and will sync automatically when you reconnect.
                    </div>
                )}

                {submitError && (
                    <div className="text-sm text-danger bg-danger/8 border border-danger/25 rounded-lg px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                        <span className="min-w-0">{submitError}</span>
                        <button onClick={() => void submitExam()} disabled={submitting} className="btn-primary px-3 py-1.5 text-xs shrink-0">
                            Retry submit
                        </button>
                    </div>
                )}

                {questions.map((q, i) => (
                    <div key={q.id} className="glass glass-glow p-5">
                        <div className="flex items-start justify-between gap-4 mb-3">
                            <p className="font-extrabold text-ink">{i + 1}. {q.prompt}</p>
                            <span className="shrink-0 chip bg-ink/5 border border-line text-muted">{q.points} pts · {q.type}</span>
                        </div>

                        {q.type === 'mcq' && (
                            <div className="space-y-1.5">
                                {(randomized ? optionOrder((q.options || []).length, Number(attemptId) || 1, q.id) : (q.options || []).map((_, k) => k)).map(idx => ({ idx, opt: (q.options || [])[idx] })).map(({ idx, opt }) => (
                                    <label key={idx} className="flex items-center gap-2 text-sm cursor-pointer rounded-lg px-2 -mx-2 py-1 transition-colors hover:bg-accent/5 text-ink-soft">
                                        <input
                                            type="checkbox"
                                            name={`q${q.id}`}
                                            value={idx}
                                            checked={selectedFor(q.id).includes(idx)}
                                            onChange={() => toggleMcq(q.id, idx)}
                                            className="accent-accent"
                                        />
                                        <span>{opt}</span>
                                    </label>
                                ))}
                                <p className="text-xs text-muted mt-1">Select all answers that apply.</p>
                            </div>
                        )}

                        {(q.type === 'essay' || q.type === 'practical') && (
                            <textarea
                                name={`q${q.id}`}
                                aria-label={`Answer to question ${i + 1}`}
                                value={answers[q.id] || ''}
                                onChange={e => updateAnswer(q.id, e.target.value)}
                                onPaste={e => { e.preventDefault(); void logEvent('paste_blocked', { questionId: q.id }); }}
                                rows={q.type === 'practical' ? 10 : 6}
                                placeholder={q.type === 'practical' ? 'Type or write your answer here (paste is disabled)…' : 'Write your answer here…'}
                                className="input-glass resize-none"
                            />
                        )}
                    </div>
                ))}
            </div>

            <div className="fixed bottom-0 left-0 right-0 bg-ink/90 backdrop-blur-xl border-t border-line/10 px-4 sm:px-6 py-3 flex items-center justify-between gap-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <span className="text-[11px] sm:text-xs text-muted hidden sm:block">Auto-saves on this device & syncs to the server</span>
                <button
                    onClick={() => { if (window.confirm('Submit your exam for grading? You cannot change answers afterwards.')) void submitExam(); }}
                    disabled={submitting}
                    className="flex-1 sm:flex-none bg-gradient-to-r from-accent to-accent-strong text-white px-6 py-2.5 rounded-lg font-extrabold shadow-lg shadow-accent/25 hover:shadow-accent/40 hover:brightness-110 disabled:opacity-50 transition-all duration-200"
                >
                    {submitting ? 'Submitting…' : 'Submit Exam'}
                </button>
            </div>
        </div>
    );
}
