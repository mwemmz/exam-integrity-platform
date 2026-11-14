import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, getToken } from '../../lib/api';
import ExamNav from '../../components/ExamNav';

interface Exam {
    id: number;
    title: string;
    status: string;
}

interface Row {
    attemptId: number;
    studentName: string;
    studentEmail: string;
    status: string;
    submittedAt: string | null;
    totalScore: number | null;
    violations: number;
    flagged_for_review: boolean;
}

const BASE = import.meta.env.VITE_API_BASE_URL || '';

export default function GradebookPage() {
    const { examId = '' } = useParams();
    const [exam, setExam] = useState<Exam | null>(null);
    const [rows, setRows] = useState<Row[]>([]);
    const [selected, setSelected] = useState<Set<number>>(new Set());
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        api<Exam>(`/api/exams/${examId}`).then(setExam).catch(() => {});
        api<Row[]>(`/api/instructor/exams/${examId}/gradebook`)
            .then(setRows)
            .catch(err => setError(err instanceof Error ? err.message : 'Failed to load gradebook'));
    }, [examId]);

    useEffect(load, [load]);

    const toggle = (attemptId: number) => {
        setSelected(s => {
            const n = new Set(s);
            if (n.has(attemptId)) n.delete(attemptId); else n.add(attemptId);
            return n;
        });
    };

    const toggleAll = () => {
        setSelected(s => s.size === rows.length ? new Set() : new Set(rows.map(r => r.attemptId)));
    };

    const flash = (msg: string) => {
        setNotice(msg);
        setTimeout(() => setNotice(''), 3000);
    };

    const bulkFlag = async () => {
        if (!selected.size) return;
        setBusy(true);
        try {
            await api(`/api/instructor/exams/${examId}/bulk/flag`, {
                method: 'POST',
                body: { attemptIds: Array.from(selected), flagged: true }
            });
            flash(`Flagged ${selected.size} attempt(s) for review.`);
            setSelected(new Set());
            load();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to flag attempts');
        } finally {
            setBusy(false);
        }
    };

    const bulkRelease = async () => {
        if (!selected.size) return;
        if (!window.confirm(`Release grades for the selected ${selected.size} attempt(s)? Students will see their scores immediately.`)) return;
        setBusy(true);
        try {
            await api(`/api/instructor/exams/${examId}/bulk/release`, {
                method: 'POST',
                body: { attemptIds: Array.from(selected) }
            });
            flash('Grades released. Students can now see their results.');
            load();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to release grades');
        } finally {
            setBusy(false);
        }
    };

    const exportCsv = async () => {
        try {
            const res = await fetch(`${BASE}/api/instructor/exams/${examId}/export/csv`, {
                headers: { Authorization: `Bearer ${getToken()}` }
            });
            if (!res.ok) throw new Error('Export failed');
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'exam_results.csv';
            a.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to export');
        }
    };

    const [todayOnly, setTodayOnly] = useState(false);
    const exportData = async (kind: 'sessions' | 'events') => {
        try {
            const res = await fetch(`${BASE}/api/instructor/exams/${examId}/export/${kind}${todayOnly ? '?today=1' : ''}`, {
                headers: { Authorization: `Bearer ${getToken()}` }
            });
            if (!res.ok) throw new Error('Export failed');
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `exam_${examId}_${kind}${todayOnly ? '_today' : ''}.csv`;
            a.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to export');
        }
    };

    const pill = (status: string) => {
        if (status === 'auto_submitted') return 'bg-danger/10 text-danger border border-danger/25';
        if (status === 'submitted') return 'bg-ok/10 text-ok border border-ok/30';
        return 'bg-warm/12 text-warm-ink border border-warm/40';
    };

    return (
        <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                    <Link to="/instructor" className="text-accent hover:text-accent-strong hover:underline text-sm font-medium">← All exams</Link>
                    <h1 className="text-[2rem] font-extrabold tracking-tight text-on-canvas">{exam ? exam.title : 'Gradebook'}</h1>
                </div>
                <div className="flex gap-2 flex-wrap">
                    <ExamNav examId={examId} current="gradebook" />
                    <button onClick={() => void exportCsv()} className="btn-soft px-3 py-1.5 text-xs">Export CSV</button>
                    <button onClick={() => void exportData('sessions')} className="btn-soft px-3 py-1.5 text-xs">Download sessions</button>
                    <button onClick={() => void exportData('events')} className="btn-soft px-3 py-1.5 text-xs">Download flags</button>
                    <label className="flex items-center gap-1.5 text-xs text-on-canvas"><input type="checkbox" checked={todayOnly} onChange={e => setTodayOnly(e.target.checked)} /> Today only</label>
                </div>
            </div>
            {error && <div className="text-sm text-danger bg-danger/8 border border-danger/25 rounded-lg px-3 py-2">{error}</div>}
            {notice && <div className="text-sm text-ok bg-ok/10 border border-ok/30 rounded-lg px-3 py-2">{notice}</div>}

            <div className="flex gap-2 flex-wrap items-center">
                <span className="text-xs text-muted">{selected.size} selected</span>
                <button onClick={() => void bulkFlag()} disabled={busy || !selected.size} className="btn-light px-3 py-1.5 text-xs border-warm/60 text-warm-ink">Flag for review</button>
                <button onClick={() => void bulkRelease()} disabled={busy || !selected.size} className="btn-primary px-3 py-1.5 text-xs">Release grades</button>
            </div>

            <div className="glass overflow-hidden">
                <div className="scroll-x">
                    <table className="tbl w-full text-sm min-w-[760px]">
                        <thead>
                            <tr>
                                <th className="th w-8">
                                    <input type="checkbox" checked={selected.size === rows.length && rows.length > 0} onChange={toggleAll} className="accent-accent" aria-label="Select all" />
                                </th>
                                <th className="th">Student</th>
                                <th className="th">Status</th>
                                <th className="th">Score</th>
                                <th className="th">Violations</th>
                                <th className="th">Submitted</th>
                                <th className="th"></th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.length === 0 && (
                                <tr><td colSpan={7} className="td text-center text-muted py-8">No attempts yet.</td></tr>
                            )}
                            {rows.map(r => (
                                <tr key={r.attemptId} className={r.flagged_for_review ? 'bg-warm/8' : ''}>
                                    <td className="td">
                                        <input type="checkbox" checked={selected.has(r.attemptId)} onChange={() => toggle(r.attemptId)} className="accent-accent" aria-label={`Select ${r.studentName}`} />
                                    </td>
                                    <td className="td">
                                        <p className="font-extrabold text-ink">{r.studentName}</p>
                                        <p className="text-xs text-muted">{r.studentEmail}</p>
                                        {r.flagged_for_review && <span className="chip bg-warm/12 border border-warm/40 text-warm-ink mt-1">flagged</span>}
                                    </td>
                                    <td className="td"><span className={`chip ${pill(r.status)}`}>{r.status.replace('_', ' ')}</span></td>
                                    <td className="td font-extrabold text-ink">{r.totalScore ?? '—'}</td>
                                    <td className="td">
                                        {r.violations > 0
                                            ? <span className={`chip ${r.status === 'in_progress' ? 'bg-danger/10 text-danger border border-danger/25' : 'bg-warm/12 text-warm-ink border border-warm/40'}`}>{r.violations}</span>
                                            : <span className="text-muted">0</span>}
                                    </td>
                                    <td className="td text-muted text-xs">{r.submittedAt ? new Date(r.submittedAt).toLocaleString() : '—'}</td>
                                    <td className="td text-right">
                                        <Link to={`/instructor/exams/${examId}/attempts/${r.attemptId}`} className="text-accent hover:text-accent-strong hover:underline font-semibold whitespace-nowrap">Review →</Link>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}