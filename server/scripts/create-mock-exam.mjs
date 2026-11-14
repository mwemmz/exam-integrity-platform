// Creates the "ExamTech mock sitting" on a database, without deleting anything.
// Safe to run twice: it reuses what already exists and only adds what is missing.
//
//   DATABASE_URL=<postgres url> node scripts/create-mock-exam.mjs
//
// Optional settings (environment variables):
//   MOCK_STUDENTS            number of mock student accounts to make (default 30)
//   MOCK_INSTRUCTOR_EMAIL    an existing instructor account to own the exam (default: makes mock.lecturer@examtech.test)
//   MOCK_MINUTES             time limit in minutes (default 20)
//   MOCK_LOGINS_FILE         where to write the logins (default mock_logins.csv)
//
// New accounts get a random password, shown once in the logins file. An account that already
// exists keeps its old password, so keep the file from the first run.
import { writeFileSync } from 'fs';
import { randomInt } from 'crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL first.'); process.exit(1); }
const N = Math.max(1, parseInt(process.env.MOCK_STUDENTS || '30', 10));
const MINUTES = parseInt(process.env.MOCK_MINUTES || '20', 10);
const TITLE = 'ExamTech mock sitting - 14 Nov 2026';
const GROUP = 'ExamTech mock sitting';
const FILE = process.env.MOCK_LOGINS_FILE || 'mock_logins.csv';
const pool = new pg.Pool({ connectionString: url, ssl: /localhost|127\.0\.0\.1/.test(url) ? undefined : { rejectUnauthorized: false } });

const QUESTIONS = [
  ['What does an entrepreneur mainly do?', ['Spots a need and organises resources to meet it', 'Works only for a government', 'Avoids all risk', 'Only invests in shares'], 0],
  ['Which of these is a start-up cost?', ['Registering the company', 'Next year’s profit', 'A customer’s thank-you', 'Last year’s weather'], 0],
  ['What is a unique selling point?', ['What makes a product different from competitors', 'The price of rent', 'A type of tax', 'The owner’s name'], 0],
  ['Revenue minus costs equals what?', ['Profit', 'Capital', 'Inventory', 'Equity'], 0],
  ['Which is a fixed cost?', ['Monthly office rent', 'Materials used per item sold', 'Sales commission', 'Delivery fuel per trip'], 0],
  ['What is a business plan mainly used for?', ['To show how the business will work and earn money', 'To avoid paying tax', 'To replace a bank account', 'To hire only family'], 0],
  ['What does a pilot test do?', ['Tries the product on a small scale before a full launch', 'Closes the business', 'Sets the tax rate', 'Prints the logo'], 0],
  ['Which describes a target market?', ['The group of customers a business aims to serve', 'The shop’s car park', 'A supplier list', 'A bank loan'], 0],
  ['What is working capital?', ['Money available to run day-to-day operations', 'The owner’s house', 'A long-term loan only', 'The company logo'], 0],
  ['Why do businesses study competitors?', ['To understand how they can serve customers better', 'To copy their passwords', 'To avoid ever pricing', 'To stop advertising'], 0]
];

const randPass = () => { const a = 'abcdefghjkmnpqrstuvwxyz23456789'; let s = ''; for (let i = 0; i < 8; i++) s += a[randomInt(a.length)]; return s; };

const c = await pool.connect();
try {
  await c.query('BEGIN');
  // Instructor and institution
  let inst, ins;
  const wanted = process.env.MOCK_INSTRUCTOR_EMAIL || 'mock.lecturer@examtech.test';
  const u = await c.query('SELECT id, institution_id FROM users WHERE email = $1', [wanted]);
  const logins = [];
  if (u.rows.length) {
    ins = u.rows[0].id; inst = u.rows[0].institution_id;
  } else {
    if (process.env.MOCK_INSTRUCTOR_EMAIL) throw new Error('No user with email ' + wanted);
    const i = await c.query("SELECT id FROM institutions WHERE name = 'ExamTech Mock' LIMIT 1");
    inst = i.rows.length ? i.rows[0].id : (await c.query("INSERT INTO institutions (name) VALUES ('ExamTech Mock') RETURNING id")).rows[0].id;
    const pw = randPass();
    ins = (await c.query("INSERT INTO users (institution_id, name, email, password_hash, role) VALUES ($1,'Mock Lecturer',$2,$3,'instructor') RETURNING id", [inst, wanted, await bcrypt.hash(pw, 10)])).rows[0].id;
    logins.push(['instructor', wanted, pw]);
  }
  // Exam
  let exam = (await c.query('SELECT id FROM exams WHERE title = $1 AND instructor_id = $2', [TITLE, ins])).rows[0]?.id;
  if (!exam) {
    exam = (await c.query(
      `INSERT INTO exams (institution_id, instructor_id, title, description, time_limit_minutes, published, grades_released, proctoring_policy, webcam_enabled, audio_enabled)
       VALUES ($1,$2,$3,$4,$5,TRUE,FALSE,'flag_only',TRUE,TRUE) RETURNING id`,
      [inst, ins, TITLE, 'A short mock sitting for the ExamTech business plan. Your camera and microphone are monitored; flags are reviewed by a lecturer and nothing is auto-submitted.', MINUTES])).rows[0].id;
    for (let i = 0; i < QUESTIONS.length; i++) {
      const [q, opts, ans] = QUESTIONS[i];
      await c.query("INSERT INTO questions (exam_id, type, prompt, points, order_index, options, correct_answer) VALUES ($1,'mcq',$2,1,$3,$4,$5)", [exam, q, i, JSON.stringify(opts), JSON.stringify([ans])]);
    }
  }
  // Group, students, assignment
  let grp = (await c.query('SELECT id FROM student_groups WHERE name = $1 AND institution_id = $2', [GROUP, inst])).rows[0]?.id;
  if (!grp) grp = (await c.query('INSERT INTO student_groups (institution_id, name) VALUES ($1,$2) RETURNING id', [inst, GROUP])).rows[0].id;
  for (let i = 1; i <= N; i++) {
    const email = `mock${String(i).padStart(2, '0')}@examtech.test`;
    let sid = (await c.query('SELECT id FROM users WHERE email = $1', [email])).rows[0]?.id;
    if (!sid) {
      const pw = randPass();
      sid = (await c.query("INSERT INTO users (institution_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,'student') RETURNING id", [inst, `Mock Student ${String(i).padStart(2, '0')}`, email, await bcrypt.hash(pw, 10)])).rows[0].id;
      logins.push(['student', email, pw]);
    }
    await c.query('INSERT INTO student_group_members (group_id, student_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [grp, sid]);
  }
  await c.query('INSERT INTO exam_assignments (exam_id, group_id) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM exam_assignments WHERE exam_id=$1 AND group_id=$2)', [exam, grp]);
  await c.query('COMMIT');
  if (logins.length) writeFileSync(FILE, 'role,email,password\n' + logins.map(l => l.join(',')).join('\n') + '\n', { flag: 'a' });
  console.log(`Exam #${exam} "${TITLE}" is ready, assigned to group "${GROUP}" with ${N} mock students.`);
  console.log(logins.length ? `${logins.length} new login(s) written to ${FILE}. Keep that file.` : 'No new accounts were needed.');
} catch (e) {
  await c.query('ROLLBACK').catch(() => {});
  console.error('Failed, nothing was changed:', e.message);
  process.exitCode = 1;
} finally { c.release(); await pool.end(); }
