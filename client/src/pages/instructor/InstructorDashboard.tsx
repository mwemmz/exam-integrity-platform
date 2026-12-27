import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../lib/api';

interface Exam {
    id: number;
    title: string;
    description: string | null;
    status: string;
    time_limit_minutes: number | null;
    grades_released: boolean;
    assigned_groups?: string[];
    proctoring_policy?: string;
    max_attempts?: number;
    randomize_order?: boolean;
    access_code?: string | null;
    lab_networks?: string | null;
}

interface DraftQ {
    type: 'mcq' | 'essay' | 'practical';
    prompt: string;
    points: number;
    optionsText: string;
    correct: number[];
}

interface Group {
    id: number;
    name: string;
    member_count?: number;
}

interface Student {
    id: number;
    name: string;
    email: string;
}

interface BankItem {
    id: number;
    type: string;
    prompt: string;
    points: number;
    options?: string[] | null;
    correct_answer?: number[] | null;
    instructor_name: string;
}

interface Accommodation {
    exam_id: number;
    student_id: number;
    extra_time_minutes: number | null;
    custom_start_at: string | null;
    custom_end_at: string | null;
    student_name: string;
    student_email: string;
}

export default function InstructorDashboard() {
    const [exams, setExams] = useState<Exam[]>([]);
    const [groups, setGroups] = useState<Group[]>([]);
    const [students, setStudents] = useState<Student[]>([]);
    const [error, setError] = useState('');

    // builder
    const [showForm, setShowForm] = useState(false);
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [timeLimit, setTimeLimit] = useState('60');
    const [policy, setPolicy] = useState<'auto_submit' | 'flag_only'>('auto_submit');
    const [maxAttempts, setMaxAttempts] = useState('1');
    const [randomize, setRandomize] = useState(true);
    const [labNets, setLabNets] = useState('');
    const [needCode, setNeedCode] = useState(false);
    const [shownCode, setShownCode] = useState('');
    const [questions, setQuestions] = useState<DraftQ[]>([]);
    const [selectedGroupIds, setSelectedGroupIds] = useState<number[]>([]);
    const [saving, setSaving] = useState(false);
    const [editingId, setEditingId] = useState<number | null>(null);
    const [questionsLocked, setQuestionsLocked] = useState(false);

    // question bank
    const [bankOpen, setBankOpen] = useState(false);
    const [bankItems, setBankItems] = useState<BankItem[]>([]);
    const [bankType, setBankType] = useState('');
    const [bankSearch, setBankSearch] = useState('');
    const [bankLoading, setBankLoading] = useState(false);

    // groups management
    const [showGroups, setShowGroups] = useState(false);
    const [newGroupName, setNewGroupName] = useState('');
    const [groupMembers, setGroupMembers] = useState<Record<number, number[]>>({});

    // accommodations
    const [accForExam, setAccForExam] = useState<Exam | null>(null);
    const [accommodations, setAccommodations] = useState<Accommodation[]>([]);
    const [accStudentId, setAccStudentId] = useState<number | null>(null);
    const [accExtra, setAccExtra] = useState('0');
    const [accStart, setAccStart] = useState('');
    const [accEnd, setAccEnd] = useState('');

    const loadExams = useCallback(() => {
        api<Exam[]>('/api/exams').then(setExams).catch(err => setError(err instanceof Error ? err.message : 'Failed to load exams'));
    }, []);

    const loadGroups = useCallback(() => {
        api<Group[]>('/api/instructor/groups').then(setGroups).catch(() => {});
    }, []);

    const loadStudents = useCallback(() => {
        api<Student[]>('/api/instructor/students').then(setStudents).catch(() => {});
    }, []);

    useEffect(loadExams, [loadExams]);
    useEffect(loadGroups, [loadGroups]);
    useEffect(loadStudents, [loadStudents]);

    const loadBank = useCallback(async () => {
        setBankLoading(true);
        try {
            const params = new URLSearchParams();
            if (bankType) params.set('type', bankType);
            if (bankSearch) params.set('search', bankSearch);
            setBankItems(await api<BankItem[]>(`/api/instructor/bank?${params.toString()}`));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load question bank');
        } finally {
            setBankLoading(false);
        }
    }, [bankType, bankSearch]);

    useEffect(() => {
        if (bankOpen) void loadBank();
    }, [bankOpen, loadBank]);

    const addQuestion = (type: DraftQ['type']) => {
        setQuestions(qs => [...qs, { type, prompt: '', points: 10, optionsText: '', correct: [] }]);
    };

    const updateQ = (i: number, patch: Partial<DraftQ>) => {
        setQuestions(qs => qs.map((q, j) => (j === i ? { ...q, ...patch } : q)));
    };

    const saveQToBank = async (i: number) => {
        const q = questions[i];
        if (!q.prompt.trim()) { setError('Question has no prompt to save.'); return; }
        try {
            await api('/api/instructor/bank', {
                method: 'POST',
                body: {
                    type: q.type,
                    prompt: q.prompt,
                    points: q.points,
                    options: q.type === 'mcq' ? q.optionsText.split(',').map(s => s.trim()).filter(Boolean) : undefined,
                    correctAnswer: q.type === 'mcq' ? [...q.correct].sort((a, b) => a - b) : undefined
                }
            });
            setError('Saved to question bank.');
            setTimeout(() => setError(''), 2000);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save to bank');
        }
    };

    const importFromBank = (item: BankItem) => {
        const q: DraftQ = {
            type: item.type as DraftQ['type'],
            prompt: item.prompt,
            points: item.points,
            optionsText: Array.isArray(item.options) ? item.options.join(', ') : '',
            correct: Array.isArray(item.correct_answer) ? item.correct_answer : []
        };
        setQuestions(qs => [...qs, q]);
    };

    const startEdit = async (e: Exam) => {
        setError('');
        try {
            const [qs, gids] = await Promise.all([
                api<Array<{ type: DraftQ['type']; prompt: string; points: number; options: string[] | null; correct_answer: number[] | null }>>(`/api/exams/${e.id}/questions`),
                api<number[]>(`/api/exams/${e.id}/assignments`)
            ]);
            setEditingId(e.id);
            setTitle(e.title);
            setDescription(e.description || '');
            setTimeLimit(String(e.time_limit_minutes || 60));
            setPolicy(e.proctoring_policy === 'flag_only' ? 'flag_only' : 'auto_submit');
            setMaxAttempts(String(e.max_attempts || 1));
            setRandomize(e.randomize_order !== false);
            setLabNets(e.lab_networks || ''); setNeedCode(!!e.access_code); setShownCode(e.access_code || '');
            setSelectedGroupIds(gids);
            setQuestions(qs.map(q => ({
                type: q.type, prompt: q.prompt, points: q.points,
                optionsText: Array.isArray(q.options) ? q.options.join(', ') : '',
                correct: Array.isArray(q.correct_answer) ? q.correct_answer : []
            })));
            // Questions are locked once a student has started; the server enforces this too.
            const gb = await api<unknown[]>(`/api/instructor/exams/${e.id}/gradebook`).catch(() => []);
            setQuestionsLocked(Array.isArray(gb) && gb.length > 0);
            setShowForm(true);
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load exam for editing');
        }
    };

    const cancelForm = () => {
        setShowForm(false); setEditingId(null); setQuestionsLocked(false);
        setTitle(''); setDescription(''); setTimeLimit('60'); setPolicy('auto_submit'); setMaxAttempts('1'); setRandomize(true); setLabNets(''); setNeedCode(false); setShownCode(''); setQuestions([]); setSelectedGroupIds([]);
    };

    const createExam = async () => {
        if (!title.trim() || questions.length === 0) {
            setError('A title and at least one question are required.');
            return;
        }
        for (let i = 0; i < questions.length; i++) {
            if (!questions[i].prompt.trim()) { setError(`Question ${i + 1} needs a prompt.`); return; }
            if (questions[i].type === 'mcq' && questions[i].correct.length === 0) {
                setError(`MCQ question ${i + 1} needs at least one correct answer marked.`);
                return;
            }
        }
        setSaving(true);
        setError('');
        try {
            await api(editingId ? `/api/exams/${editingId}` : '/api/exams', {
                method: editingId ? 'PUT' : 'POST',
                body: {
                    title,
                    description,
                    timeLimitMinutes: Number(timeLimit) || null,
                    randomizeOrder: randomize,
                    labNetworks: labNets,
                    requireCode: needCode,
                    proctoringPolicy: policy,
                    maxAttempts: Math.max(1, Math.min(10, Number(maxAttempts) || 1)),
                    groupIds: selectedGroupIds,
                    questions: questionsLocked ? undefined : questions.map(q => ({
                        type: q.type,
                        prompt: q.prompt,
                        points: q.points,
                        options: q.type === 'mcq'
                            ? q.optionsText.split(',').map(s => s.trim()).filter(Boolean)
                            : undefined,
                        correctAnswer: q.type === 'mcq' ? [...q.correct].sort((a, b) => a - b) : undefined
                    }))
                }
            });
            setTitle(''); setDescription(''); setTimeLimit('60'); setPolicy('auto_submit'); setMaxAttempts('1'); setRandomize(true); setLabNets(''); setNeedCode(false); setShownCode(''); setQuestions([]); setSelectedGroupIds([]); setShowForm(false); setEditingId(null); setQuestionsLocked(false);
            loadExams();
        } catch (err) {
            setError(err instanceof Error ? err.message : (editingId ? 'Failed to save exam' : 'Failed to create exam'));
        } finally {
            setSaving(false);
        }
    };

    const togglePublish = async (e: Exam) => {
        try {
            await api(`/api/exams/${e.id}/publish`, { method: 'POST', body: { published: e.status !== 'published' } });
            loadExams();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to update exam');
        }
    };

    const toggleRelease = async (e: Exam) => {
        try {
            await api(`/api/instructor/exams/${e.id}/release`, { method: 'POST', body: { gradesReleased: !e.grades_released } });
            loadExams();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to update exam');
        }
    };

    const duplicateExam = async (e: Exam) => {
        try {
            await api(`/api/exams/${e.id}/duplicate`, { method: 'POST' });
            loadExams();
            setError('Exam duplicated — edit the copy, then publish.');
            setTimeout(() => setError(''), 3000);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to duplicate exam');
        }
    };

    const openAccommodations = async (e: Exam) => {
        loadStudents();
        setAccForExam(e);
        setAccStudentId(null); setAccExtra('0'); setAccStart(''); setAccEnd('');
        try {
            setAccommodations(await api<Accommodation[]>(`/api/instructor/exams/${e.id}/accommodations`));
        } catch {
            setAccommodations([]);
        }
    };

    const saveAccommodation = async () => {
        if (!accForExam || !accStudentId) return;
        try {
            await api(`/api/instructor/exams/${accForExam.id}/accommodations`, {
                method: 'POST',
                body: {
                    studentId: accStudentId,
                    extraTimeMinutes: Number(accExtra) || 0,
                    customStartAt: accStart ? new Date(accStart).toISOString() : null,
                    customEndAt: accEnd ? new Date(accEnd).toISOString() : null
                }
            });
            setAccExtra('0'); setAccStart(''); setAccEnd('');
            setAccommodations(await api<Accommodation[]>(`/api/instructor/exams/${accForExam.id}/accommodations`));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save accommodation');
        }
    };

    const removeAccommodation = async (studentId: number) => {
        if (!accForExam) return;
        try {
            await api(`/api/instructor/exams/${accForExam.id}/accommodations/${studentId}`, { method: 'DELETE' });
            setAccommodations(await api<Accommodation[]>(`/api/instructor/exams/${accForExam.id}/accommodations`));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to remove accommodation');
        }
    };

    const createGroup = async () => {
        if (!newGroupName.trim()) return;
        try {
            await api('/api/instructor/groups', { method: 'POST', body: { name: newGroupName } });
            setNewGroupName('');
            loadGroups();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to create group');
        }
    };

    const toggleMember = async (groupId: number, studentId: number) => {
        const current = groupMembers[groupId] || [];
        const next = current.includes(studentId) ? current.filter(x => x !== studentId) : [...current, studentId];
        setGroupMembers(g => ({ ...g, [groupId]: next }));
        try {
            await api(`/api/instructor/groups/${groupId}/members`, { method: 'POST', body: { studentIds: next } });
            loadGroups();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to update group');
        }
    };

    return (
        <div className="dashboard-page max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <h1 className="text-[2rem] font-extrabold tracking-tight text-on-canvas">Instructor Dashboard</h1>
                <div className="dashboard-actions flex gap-2 flex-wrap">
                    <Link to="/instructor/violations" className="btn-soft px-4 py-2 text-sm">Violation Tracker</Link>
                    <button onClick={() => { if (!showGroups) loadStudents(); setShowGroups(v => !v); }} className="btn-soft px-4 py-2 text-sm">{showGroups ? 'Done' : 'Manage groups'}</button>
                    <button
                        onClick={() => (showForm ? cancelForm() : setShowForm(true))}
                        className={showForm ? 'btn-soft px-4 py-2 text-sm' : 'btn-primary px-4 py-2 text-sm'}
                    >
                        {showForm ? 'Cancel' : '+ New Exam'}
                    </button>
                </div>
            </div>

            {error && <div className="text-sm text-danger bg-danger/8 border border-danger/25 rounded-lg px-3 py-2">{error}</div>}

            {showGroups && (
                <div className="glass-strong p-5 space-y-4">
                    <div className="flex items-center justify-between">
                        <h2 className="font-extrabold text-ink">Student groups</h2>
                        <div className="flex gap-2">
                            <input value={newGroupName} onChange={e => setNewGroupName(e.target.value)} placeholder="New group name" className="input-glass w-44" />
                            <button onClick={createGroup} className="btn-primary px-3 py-1.5 text-xs">Add</button>
                        </div>
                    </div>
                    <div className="space-y-3">
                        {groups.length === 0 && <p className="text-sm text-muted">No groups yet.</p>}
                        {groups.map(g => (
                            <div key={g.id} className="glass p-4 space-y-2">
                                <div className="flex items-center justify-between flex-wrap gap-2">
                                    <p className="font-extrabold text-sm text-ink">{g.name} <span className="text-xs text-muted font-medium">({g.member_count || 0} students)</span></p>
                                    <div className="flex flex-wrap gap-1.5">
                                        {students.map(s => (
                                            <button
                                                key={s.id}
                                                onClick={() => void toggleMember(g.id, s.id)}
                                                className={`chip border px-2.5 py-1 cursor-pointer transition-colors ${(groupMembers[g.id] || []).includes(s.id) ? 'bg-danger/10 border-danger/40 text-danger' : 'bg-surface border-line text-muted hover:border-accent/50'}`}
                                                title={`${s.name} (${s.email})`}
                                            >
                                                {s.name.split(' ')[0]}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {showForm && (
                <div className="glass-strong p-5 space-y-4">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                        <h2 className="font-extrabold text-ink">{editingId ? `Edit Exam #${editingId}` : 'Create Exam'}</h2>
                        <button onClick={() => setBankOpen(v => !v)} className="btn-light px-3 py-1.5 text-xs border-ink-2/25">
                            {bankOpen ? 'Close question bank' : 'Import from question bank'}
                        </button>
                    </div>

                    {bankOpen && (
                        <div className="glass p-4 space-y-3">
                            <div className="flex gap-2 flex-wrap">
                                <select value={bankType} onChange={e => setBankType(e.target.value)} className="input-glass bg-surface w-32">
                                    <option value="">All types</option>
                                    <option value="mcq">MCQ</option>
                                    <option value="essay">Essay</option>
                                    <option value="practical">Practical</option>
                                </select>
                                <input value={bankSearch} onChange={e => setBankSearch(e.target.value)} placeholder="Search questions…" className="input-glass flex-1 min-w-[160px]" />
                            </div>
                            {bankLoading && <p className="text-xs text-muted">Loading…</p>}
                            {!bankLoading && bankItems.length === 0 && <p className="text-xs text-muted">No bank questions match.</p>}
                            {bankItems.map(item => (
                                <div key={item.id} className="flex items-start justify-between gap-3 border-b border-line pb-2">
                                    <div className="min-w-0">
                                        <p className="text-sm text-ink-soft">{item.prompt}</p>
                                        <p className="text-[11px] text-muted">by {item.instructor_name} · {item.type} · {item.points} pts</p>
                                    </div>
                                    <button onClick={() => importFromBank(item)} className="btn-primary px-3 py-1 text-xs shrink-0">+ Add</button>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <input id="exam-title" name="title" aria-label="Exam title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Exam title" className="input-glass col-span-2" />
                        <input id="exam-time-limit" name="timeLimitMinutes" type="number" min="1" aria-label="Time limit in minutes" value={timeLimit} onChange={e => setTimeLimit(e.target.value)} placeholder="Time limit (min)" className="input-glass" />
                        <select aria-label="Proctoring policy" value={policy} onChange={e => setPolicy(e.target.value as 'auto_submit' | 'flag_only')} className="input-glass">
                            <option value="auto_submit">Violations: auto-submit exam</option>
                            <option value="flag_only">Violations: flag for human review only</option>
                        </select>
                        <label className="text-xs text-muted flex items-center gap-2 col-span-3 sm:col-span-1">
                            Attempts allowed
                            <input id="exam-max-attempts" name="maxAttempts" type="number" min="1" max="10" aria-label="Attempts allowed per student" value={maxAttempts} onChange={e => setMaxAttempts(e.target.value)} className="input-glass w-20" />
                            <span>1 = real exam; more for practice or testing</span>
                        </label>
                        <label className="text-xs text-muted flex items-center gap-2 col-span-3 sm:col-span-2">
                            <input type="checkbox" checked={randomize} onChange={e => setRandomize(e.target.checked)} className="accent-accent" />
                            Different paper for every student (questions and answer options shuffled)
                        </label>
                        <div className="col-span-3 rounded-lg border border-line p-3 space-y-2">
                            <p className="text-sm font-bold text-ink">Exam-room mode (optional)</p>
                            <input aria-label="Allowed exam room networks" value={labNets} onChange={e => setLabNets(e.target.value)}
                                placeholder="Room network address(es), e.g. 41.63.10.20, 196.1.2.0/24 — leave blank to allow any network" className="input-glass w-full" />
                            <label className="text-xs text-muted flex items-center gap-2">
                                <input type="checkbox" checked={needCode} onChange={e => setNeedCode(e.target.checked)} className="accent-accent" />
                                Students need a code that the invigilator reads out in the room
                                {needCode && shownCode && <span className="font-mono font-extrabold text-ink tracking-widest">{shownCode}</span>}
                                {needCode && !shownCode && <span>(shown here after you save)</span>}
                            </label>
                            <p className="text-xs text-muted">With these on, the exam can only be started or resumed from that room's network, and only with the code. Use it with the locked lab setup in <span className="font-mono">lab-kiosk/</span>.</p>
                        </div>
                        <textarea id="exam-description" name="description" aria-label="Exam description" value={description} onChange={e => setDescription(e.target.value)} placeholder="Instructions / description" rows={2} className="input-glass col-span-3 resize-none" />
                    </div>

                    <div>
                        <p className="label">Visible to groups (leave blank for the whole institution)</p>
                        <div className="flex flex-wrap gap-2">
                            {groups.map(g => (
                                <button
                                    key={g.id}
                                    onClick={() => setSelectedGroupIds(ids => ids.includes(g.id) ? ids.filter(x => x !== g.id) : [...ids, g.id])}
                                    className={`chip border px-3 py-1.5 cursor-pointer transition-colors ${selectedGroupIds.includes(g.id) ? 'bg-danger/10 border-danger/40 text-danger' : 'bg-surface border-line text-muted hover:border-accent/50'}`}
                                >
                                    {g.name}
                                </button>
                            ))}
                            {groups.length === 0 && <span className="text-xs text-muted">No groups yet — add groups under “Manage groups”.</span>}
                        </div>
                    </div>

                    {questionsLocked && (
                        <div className="text-xs text-warm-ink bg-warm/12 border border-warm/40 rounded-lg px-3 py-2">
                            Students have already started this exam, so its questions are locked. You can still change the title, time limit, description, policy and groups. Duplicate the exam to change the questions.
                        </div>
                    )}

                    <div className={`space-y-3 ${questionsLocked ? 'opacity-60 pointer-events-none' : ''}`}>
                        {questions.map((q, i) => (
                            <div key={i} className="glass p-4 space-y-2">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`chip ${q.type === 'mcq' ? 'bg-ink-2/10 text-ink-2 border border-line' : q.type === 'essay' ? 'bg-warm/12 text-warm-ink border border-warm/40' : 'bg-danger/10 text-danger border border-danger/25'}`}>{q.type}</span>
                                    <span className="text-xs text-muted">Question {i + 1}</span>
                                    <div className="ml-auto flex items-center gap-2">
                                        <button onClick={() => void saveQToBank(i)} className="text-xs text-accent hover:text-accent-strong font-semibold">Save to bank</button>
                                        <label htmlFor={`q-${i}-points`} className="text-xs text-muted">Points</label>
                                        <input id={`q-${i}-points`} name={`q-${i}-points`} type="number" min="1" aria-label={`Points for question ${i + 1}`} value={q.points} onChange={e => updateQ(i, { points: Number(e.target.value) || 1 })} className="input-glass w-16 py-1 text-xs" />
                                        <button onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))} className="text-danger hover:text-accent text-xs font-semibold">Remove</button>
                                    </div>
                                </div>
                                <input id={`q-${i}-prompt`} name={`q-${i}-prompt`} aria-label={`Question ${i + 1} prompt`} value={q.prompt} onChange={e => updateQ(i, { prompt: e.target.value })} placeholder={`Question ${i + 1} prompt`} className="input-glass" />
                                {q.type === 'mcq' && (
                                    <>
                                        <input id={`q-${i}-options`} name={`q-${i}-options`} aria-label={`Question ${i + 1} options`} value={q.optionsText} onChange={e => updateQ(i, { optionsText: e.target.value, correct: [] })} placeholder="Options, comma-separated (e.g. 4, 5, 22)" className="input-glass" />
                                        {q.optionsText.split(',').map(s => s.trim()).filter(Boolean).length > 0 && (
                                            <div className="flex flex-wrap gap-3">
                                                {q.optionsText.split(',').map(s => s.trim()).filter(Boolean).map((opt, idx) => (
                                                    <label key={idx} className="flex items-center gap-1.5 text-xs bg-surface border border-line rounded-full px-3 py-1 cursor-pointer hover:border-accent/50 transition-colors text-ink-soft">
                                                        <input type="checkbox" name={`q-${i}-correct`} value={idx} checked={q.correct.includes(idx)} onChange={() => updateQ(i, { correct: q.correct.includes(idx) ? q.correct.filter(x => x !== idx) : [...q.correct, idx] })} className="accent-accent" />
                                                        <span>{opt}</span>
                                                    </label>
                                                ))}
                                            </div>
                                        )}
                                        <p className="text-xs text-muted">Check the box next to each correct option.</p>
                                    </>
                                )}
                            </div>
                        ))}
                    </div>

                    <div className={`flex gap-2 flex-wrap ${questionsLocked ? 'hidden' : ''}`}>
                        <button onClick={() => addQuestion('mcq')} className="btn-light px-3 py-1.5 text-xs border-ink-2/25">+ MCQ</button>
                        <button onClick={() => addQuestion('essay')} className="btn-light px-3 py-1.5 text-xs border-warm/50 text-warm-ink">+ Essay</button>
                        <button onClick={() => addQuestion('practical')} className="btn-light px-3 py-1.5 text-xs border-danger/30 text-danger">+ Practical</button>
                    </div>

                    <button onClick={createExam} disabled={saving} className="btn-primary px-5 py-2 text-sm">
                        {saving ? 'Saving…' : editingId ? 'Save changes' : 'Create Exam'}
                    </button>
                </div>
            )}

            {exams.length > 0 && (
                <div className="grid grid-cols-3 gap-3">
                    <div className="tinted tint-1 p-4"><p className="text-xs font-semibold uppercase tracking-wider text-ink-soft">Exams</p><p className="text-2xl font-extrabold text-ink">{exams.length}</p></div>
                    <div className="tinted tint-2 p-4"><p className="text-xs font-semibold uppercase tracking-wider text-ink-soft">Published</p><p className="text-2xl font-extrabold text-ink">{exams.filter(e => e.status === 'published').length}</p></div>
                    <div className="tinted tint-3 p-4"><p className="text-xs font-semibold uppercase tracking-wider text-ink-soft">Drafts</p><p className="text-2xl font-extrabold text-ink">{exams.filter(e => e.status !== 'published').length}</p></div>
                </div>
            )}

            <div className="space-y-3">
                {exams.length === 0 && !showForm && (
                    <p className="text-muted text-sm">No exams yet — click “+ New Exam” to build your first one.</p>
                )}
                {exams.map(exam => (
                    <div key={exam.id} className="exam-card glass glass-glow p-5 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0">
                            <p className="font-extrabold text-ink break-words">{exam.title}</p>
                            <p className="text-xs text-muted mt-0.5 break-words">
                                {exam.time_limit_minutes ? `${exam.time_limit_minutes} min · ` : ''}{exam.description || ''}
                            </p>
                            <div className="flex gap-2 mt-1.5 flex-wrap">
                                <span className="chip bg-surface text-ink border border-line font-bold" title="Use this number as exam_id in Moodle">Exam #{exam.id}</span>
                                <span className={`chip ${exam.status === 'published' ? 'bg-ok/10 text-ok border border-ok/30' : 'bg-surface text-muted border border-line'}`}>
                                    {exam.status}
                                </span>
                                <span className={`chip ${exam.grades_released ? 'bg-ink-2/8 text-ink-2 border border-line' : 'bg-warm/12 text-warm-ink border border-warm/40'}`}>
                                    {exam.grades_released ? 'grades released' : 'grades hidden'}
                                </span>
                                {Array.isArray(exam.assigned_groups) && exam.assigned_groups.length > 0 && (
                                    <span className="chip bg-surface text-muted border border-line">
                                        {exam.assigned_groups.join(', ')}
                                    </span>
                                )}
                            </div>
                            {(exam.status === 'published' ? null : (
                                <p className="text-[11px] text-warm-ink mt-1 font-medium">Draft — not visible to students yet.</p>
                            ))}
                        </div>
                        <div className="exam-actions flex gap-2 flex-wrap">
                            <Link to={`/instructor/exams/${exam.id}/gradebook`} className="btn-light px-3 py-1.5 text-xs">Gradebook</Link>
                            <Link to={`/instructor/exams/${exam.id}/live`} className="btn-light px-3 py-1.5 text-xs border-ok/30 text-ok">Live</Link>
                            <button onClick={() => void openAccommodations(exam)} className="btn-light px-3 py-1.5 text-xs border-ink-2/25">Accommodations</button>
                            <button onClick={() => void startEdit(exam)} className="btn-light px-3 py-1.5 text-xs">Edit</button>
                            <button onClick={() => void duplicateExam(exam)} className="btn-light px-3 py-1.5 text-xs">Duplicate</button>
                            <button onClick={() => toggleRelease(exam)} className="btn-light px-3 py-1.5 text-xs border-warm/50 text-warm-ink">
                                {exam.grades_released ? 'Hide grades' : 'Release grades'}
                            </button>
                            <button onClick={() => togglePublish(exam)} className={`px-3 py-1.5 rounded-lg text-xs font-extrabold shadow-lg transition-all duration-200 ${exam.status === 'published'
                                ? 'bg-gradient-to-r from-accent to-accent-strong text-white shadow-accent/25 hover:shadow-accent/40 hover:brightness-110'
                                : 'bg-warm text-on-warm shadow-warm/25 hover:brightness-95'}`}>
                                {exam.status === 'published' ? 'Unpublish' : 'Publish'}
                            </button>
                        </div>
                    </div>
                ))}
            </div>

            {accForExam && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60" onClick={() => setAccForExam(null)}>
                    <div className="glass-strong p-5 sm:p-6 w-full max-w-lg max-h-[85vh] overflow-y-auto space-y-4" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between gap-2">
                            <h3 className="font-extrabold text-ink">Accommodations — {accForExam.title}</h3>
                            <button onClick={() => setAccForExam(null)} className="text-muted hover:text-ink">✕</button>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="col-span-2">
                                <label className="label">Student</label>
                                <select value={accStudentId ?? ''} onChange={e => setAccStudentId(Number(e.target.value))} className="input-glass bg-surface w-full">
                                    <option value="">Choose a student…</option>
                                    {students.map(s => <option key={s.id} value={s.id}>{s.name} — {s.email}</option>)}
                                </select>
                            </div>
                            <div>
                                <label className="label">Extra time (minutes)</label>
                                <input type="number" min="0" value={accExtra} onChange={e => setAccExtra(e.target.value)} className="input-glass w-full" />
                            </div>
                            <div className="flex items-end">
                                <button onClick={() => void saveAccommodation()} disabled={!accStudentId} className="btn-primary px-4 py-2 text-sm w-full">Save</button>
                            </div>
                            <div className="col-span-2 grid grid-cols-2 gap-2">
                                <div>
                                    <label className="label">Custom start</label>
                                    <input type="datetime-local" value={accStart} onChange={e => setAccStart(e.target.value)} className="input-glass w-full" />
                                </div>
                                <div>
                                    <label className="label">Custom end</label>
                                    <input type="datetime-local" value={accEnd} onChange={e => setAccEnd(e.target.value)} className="input-glass w-full" />
                                </div>
                            </div>
                        </div>
                        <p className="text-xs text-muted">Extra time is added to the exam limit. A custom end time overrides it if earlier.</p>
                        <div className="space-y-2">
                            {accommodations.length === 0 && <p className="text-xs text-muted">No accommodations yet.</p>}
                            {accommodations.map(a => (
                                <div key={a.student_id} className="glass px-3 py-2 flex items-center justify-between gap-2 text-sm">
                                    <div className="min-w-0">
                                        <p className="font-extrabold text-ink truncate">{a.student_name}</p>
                                        <p className="text-[11px] text-muted">
                                            +{a.extra_time_minutes || 0} min
                                            {a.custom_start_at ? ` · starts ${new Date(a.custom_start_at).toLocaleString()}` : ''}
                                            {a.custom_end_at ? ` · ends ${new Date(a.custom_end_at).toLocaleString()}` : ''}
                                        </p>
                                    </div>
                                    <button onClick={() => void removeAccommodation(a.student_id)} className="text-danger hover:text-accent text-xs shrink-0 font-semibold">Remove</button>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}