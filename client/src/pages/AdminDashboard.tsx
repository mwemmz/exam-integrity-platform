import { useEffect, useState } from 'react';
import { api, getAuthUser, ApiError } from '../lib/api';

interface User {
    id: number;
    name: string;
    email: string;
    role: string;
    institution_id: number | null;
    created_at: string;
}

interface Institution {
    id: number;
    name: string;
}

interface AdminExam {
    id: number;
    title: string;
    published: boolean;
    instructor: string | null;
    attempts: string;
    in_progress: string;
}

export default function AdminDashboard() {
    const [users, setUsers] = useState<User[]>([]);
    const [institutions, setInstitutions] = useState<Institution[]>([]);
    const [exams, setExams] = useState<AdminExam[]>([]);
    const [selected, setSelected] = useState<Set<number>>(new Set());
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const me = getAuthUser();

    const load = () => {
        api<User[]>('/api/admin/users').then(setUsers).catch(err => setError(err instanceof Error ? err.message : 'Failed to load users'));
        api<Institution[]>('/api/admin/institutions').then(setInstitutions).catch(() => {});
        api<AdminExam[]>('/api/admin/exams').then(setExams).catch(() => {});
    };
    useEffect(load, []);

    const fail = (err: unknown) => setError(err instanceof Error ? err.message : 'Something went wrong');

    const setPublished = async (e: AdminExam, published: boolean) => {
        setError(''); setNotice('');
        try {
            try {
                await api(`/api/admin/exams/${e.id}/publish`, { method: 'POST', body: { published } });
            } catch (err) {
                if (err instanceof ApiError && err.status === 409 && window.confirm(`${err.message}\n\nUnpublish anyway?`)) {
                    await api(`/api/admin/exams/${e.id}/publish`, { method: 'POST', body: { published, force: true } });
                } else throw err;
            }
            setNotice(`"${e.title}" is now ${published ? 'published' : 'unpublished'}.`);
            load();
        } catch (err) { fail(err); }
    };

    const deleteExam = async (e: AdminExam) => {
        if (!window.confirm(`Delete the exam "${e.title}" and its questions? This cannot be undone.`)) return;
        setError(''); setNotice('');
        try {
            await api(`/api/admin/exams/${e.id}`, { method: 'DELETE' });
            setNotice(`Deleted "${e.title}".`);
            load();
        } catch (err) { fail(err); }
    };

    const deleteUsers = async (ids: number[]) => {
        const names = users.filter(u => ids.includes(u.id)).map(u => u.email);
        if (!window.confirm(`Permanently delete ${ids.length} account(s)?\n\n${names.slice(0, 8).join('\n')}${names.length > 8 ? '\n…' : ''}\n\nTheir attempts, answers and flags are deleted too. This cannot be undone.`)) return;
        setError(''); setNotice(''); setBusy(true);
        let done = 0; const problems: string[] = [];
        for (const id of ids) {
            try { await api(`/api/admin/users/${id}`, { method: 'DELETE' }); done++; }
            catch (err) { problems.push(`${users.find(u => u.id === id)?.email ?? id}: ${err instanceof Error ? err.message : 'failed'}`); }
        }
        setBusy(false); setSelected(new Set());
        setNotice(`Deleted ${done} account(s).`);
        if (problems.length) setError(problems.join(' | '));
        load();
    };

    const toggle = (id: number) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

    return (
        <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
            <h1 className="text-[2rem] font-extrabold tracking-tight text-on-canvas">Admin Dashboard</h1>
            {error && <div className="text-sm text-danger bg-danger/8 border border-danger/25 rounded-lg px-3 py-2">{error}</div>}
            {notice && <div className="text-sm text-ok bg-ok/10 border border-ok/30 rounded-lg px-3 py-2">{notice}</div>}

            <section>
                <h2 className="font-extrabold mb-2 text-on-canvas">Exams ({exams.length})</h2>
                <div className="glass overflow-hidden">
                    <div className="scroll-x">
                        <table className="tbl w-full text-sm min-w-[560px]">
                            <thead>
                                <tr><th className="th">#</th><th className="th">Title</th><th className="th">Owner</th><th className="th">Attempts</th><th className="th">Status</th><th className="th"></th></tr>
                            </thead>
                            <tbody>
                                {exams.map(e => (
                                    <tr key={e.id}>
                                        <td className="td text-muted">{e.id}</td>
                                        <td className="td font-semibold text-ink">{e.title}</td>
                                        <td className="td text-muted">{e.instructor ?? '—'}</td>
                                        <td className="td text-muted">{e.attempts}{Number(e.in_progress) > 0 ? ` (${e.in_progress} live)` : ''}</td>
                                        <td className="td">{e.published ? 'Published' : 'Unpublished'}</td>
                                        <td className="td whitespace-nowrap space-x-2">
                                            <button className="btn-soft px-3 py-1 text-xs" onClick={() => void setPublished(e, !e.published)}>{e.published ? 'Unpublish' : 'Publish'}</button>
                                            <button className="btn-soft px-3 py-1 text-xs text-danger" onClick={() => void deleteExam(e)}>Delete</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </section>

            <section>
                <h2 className="font-extrabold mb-2 text-on-canvas">Institutions</h2>
                <div className="glass overflow-hidden">
                    <div className="scroll-x">
                        <table className="tbl w-full text-sm min-w-[480px]">
                            <thead>
                                <tr><th className="th">ID</th><th className="th">Name</th></tr>
                            </thead>
                            <tbody>
                                {institutions.map(i => (
                                    <tr key={i.id}>
                                        <td className="td text-muted">{i.id}</td>
                                        <td className="td font-medium text-ink">{i.name}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </section>

            <section>
                <div className="flex items-center justify-between gap-3 mb-2 flex-wrap">
                    <h2 className="font-extrabold text-on-canvas">Users ({users.length})</h2>
                    {selected.size > 0 && <button disabled={busy} className="btn-soft px-3 py-1.5 text-xs text-danger" onClick={() => void deleteUsers(Array.from(selected))}>Delete selected ({selected.size})</button>}
                </div>
                <div className="glass overflow-hidden">
                    <div className="scroll-x">
                        <table className="tbl w-full text-sm min-w-[560px]">
                            <thead>
                                <tr><th className="th"></th><th className="th">Name</th><th className="th">Email</th><th className="th">Role</th><th className="th">Institution</th><th className="th"></th></tr>
                            </thead>
                            <tbody>
                                {users.map(u => (
                                    <tr key={u.id}>
                                        <td className="td"><input type="checkbox" disabled={u.id === me?.userId} checked={selected.has(u.id)} onChange={() => toggle(u.id)} aria-label={`Select ${u.email}`} /></td>
                                        <td className="td font-semibold text-ink">{u.name}</td>
                                        <td className="td text-muted">{u.email}</td>
                                        <td className="td"><span className={`chip border ${u.role === 'admin' ? 'bg-danger/10 border-danger/25 text-danger' : u.role === 'instructor' ? 'bg-ink-2/8 border border-line text-ink-2' : 'bg-ok/10 border border-ok/30 text-ok'}`}>{u.role}</span></td>
                                        <td className="td text-muted">{u.institution_id ?? '—'}</td>
                                        <td className="td"><button disabled={busy || u.id === me?.userId} className="btn-soft px-3 py-1 text-xs text-danger" onClick={() => void deleteUsers([u.id])}>Delete</button></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </section>
        </div>
    );
}