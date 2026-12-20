const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

// Hosted Postgres (Render / AWS) uses SSL; local Docker Postgres does not.
const DB_URL = process.env.DATABASE_URL || '';
const isLocal = /@(db|localhost|127\.0\.0\.1)[:/]/.test(DB_URL);
const useSSL = process.env.PGSSL === '0' ? false : (process.env.PGSSL === '1' ? true : !isLocal);
const pool = new Pool({ connectionString: DB_URL, ssl: useSSL ? { rejectUnauthorized: false } : false });

// Delete is NOT a role default — it is granted per-user (only Ankan holds it).
const ROLE_DEFAULTS = {
  'CTO':          { view:1, add:1, edit:1, delete:0, manage:1 },
  'Product Head': { view:1, add:1, edit:1, delete:0, manage:1 },
  // Sales: can create & work on their OWN leads only (ownonly scopes every view to what they created).
  'Sales':        { view:1, add:1, edit:1, delete:0, manage:0, ownonly:1 },
};
const DEFAULT_PASSWORD = 'omnicard@123';

const d = n => { const x = new Date(); x.setDate(x.getDate() + n); return x.toISOString().slice(0,10); };
const today = () => new Date().toISOString().slice(0,10);

async function init() {
  // wait for the database to accept connections (compose healthcheck also gates this)
  for (let i = 0; i < 30; i++) {
    try { await pool.query('SELECT 1'); break; }
    catch (e) { if (i === 29) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }

  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    role TEXT NOT NULL,
    perms JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT true,
    password_hash TEXT NOT NULL
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS projects (
    id SERIAL PRIMARY KEY,
    client TEXT NOT NULL,
    owner TEXT DEFAULT '',
    cat TEXT NOT NULL,
    integ TEXT DEFAULT '',
    title TEXT NOT NULL,
    descr TEXT DEFAULT '',
    prio TEXT DEFAULT 'Medium',
    amount BIGINT DEFAULT 0,
    comm TEXT DEFAULT 'Quoted',
    due TEXT,
    status TEXT DEFAULT 'Initial discussion',
    rev TEXT DEFAULT '',
    reason TEXT DEFAULT '',
    seen BOOLEAN DEFAULT false,
    created TEXT
  )`);

  // Scope line-items under each deliverable (added after launch; backfills existing rows with []).
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS reqs JSONB NOT NULL DEFAULT '[]'::jsonb`);
  // Whether the delivery date is Tentative or Finalized.
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS due_kind TEXT NOT NULL DEFAULT 'Tentative'`);
  // OneDrive "mother folder" that holds all documents for the deliverable.
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS folder TEXT NOT NULL DEFAULT ''`);
  // Soft delete: a deleted deliverable keeps its row (goes to "Deleted items") until permanently removed.
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);
  // Creator = who added the lead (mandatory). Backfill existing rows to Ankan (only blanks).
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS creator TEXT`);
  await pool.query(`UPDATE projects SET creator='Ankan' WHERE creator IS NULL OR creator=''`);
  // Commercial split: existing `amount` stays the one-time charge; add recurring monthly/yearly (default 0).
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS amount_monthly BIGINT DEFAULT 0`);
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS amount_yearly BIGINT DEFAULT 0`);

  await pool.query(`CREATE TABLE IF NOT EXISTS documents (
    id SERIAL PRIMARY KEY,
    project_id INT REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT,
    url TEXT
  )`);

  await pool.query(`CREATE TABLE IF NOT EXISTS notes (
    id SERIAL PRIMARY KEY,
    project_id INT REFERENCES projects(id) ON DELETE CASCADE,
    author TEXT,
    body TEXT,
    ts BIGINT
  )`);

  // Uploaded BRD files (PDF/Word). project_id is NULL while staged during "New Requirement".
  await pool.query(`CREATE TABLE IF NOT EXISTS brd_files (
    id SERIAL PRIMARY KEY,
    project_id INT REFERENCES projects(id) ON DELETE CASCADE,
    filename TEXT,
    mime TEXT,
    data BYTEA,
    uploaded_by TEXT,
    uploaded TEXT
  )`);

  // Uploaded project documents from the user's PC (any type). project_id NULL while staged.
  await pool.query(`CREATE TABLE IF NOT EXISTS doc_files (
    id SERIAL PRIMARY KEY,
    project_id INT REFERENCES projects(id) ON DELETE CASCADE,
    filename TEXT,
    mime TEXT,
    data BYTEA,
    uploaded_by TEXT,
    uploaded TEXT
  )`);

  const { rows } = await pool.query('SELECT COUNT(*)::int AS c FROM users');
  if (rows[0].c === 0) await seed();
}

async function seed() {
  const hash = bcrypt.hashSync(DEFAULT_PASSWORD, 10);
  const users = [
    ['Ankan', 'ankan@omnicard.app', 'Product Head'],
    ['Abhinav', 'abhinav@omnicard.app', 'CTO'],
    ['Roshni Khatri', 'roshni.khatri@omnicard.in', 'Sales'],
  ];
  for (const [name, email, role] of users) {
    await pool.query(
      'INSERT INTO users(name,email,role,perms,active,password_hash) VALUES($1,$2,$3,$4,true,$5)',
      [name, email, role, JSON.stringify(ROLE_DEFAULTS[role]), hash]
    );
  }
  // Delete rights belong to Ankan only (not a role default).
  await pool.query(`UPDATE users SET perms = perms || '{"delete":1}'::jsonb WHERE email='ankan@omnicard.app'`);

  const projects = [
    { client:'Acme Retail Pvt Ltd', owner:'Abhinav', cat:'API integration', integ:'ERPNext',
      title:'Sync approved spends to ERPNext', descr:'Push approved Omnicard spends into ERPNext as purchase invoices every night.',
      folder:'https://onedrive.example.com/acme-erpnext',
      reqs:['Nightly job pushes approved spends to ERPNext as purchase invoices','Map Omnicard categories to ERPNext expense heads','Retry + error log for failed pushes'],
      prio:'High', amount:220000, comm:'Signed off', due:d(8), status:'Development started', rev:'', reason:'', seen:true, created:d(-12), dueKind:'Finalized',
      docs:[{name:'BRD',url:'https://onedrive.example.com/acme-erpnext-brd'},{name:'API spec',url:'https://onedrive.example.com/acme-api'}],
      notes:[{author:'Abhinav',body:'Auth working on sandbox. Waiting on client production API key.',ts:Date.now()-1728e5},
             {author:'Ankan',body:'Client confirmed the 8th still holds.',ts:Date.now()-864e5}] },
    { client:'Blue Orbit Technologies', owner:'Abhinav', cat:'API integration', integ:'Zoho Books',
      title:'Two-way expense sync with Zoho Books', descr:'Map Omnicard categories to Zoho chart of accounts; push expenses in real time.',
      reqs:['Real-time expense push to Zoho Books','Two-way paid / unpaid status sync','Category → Zoho chart-of-accounts mapping'],
      prio:'High', amount:180000, comm:'Invoiced', due:d(-3), status:'Handed to tech', rev:d(6), reason:'Client has not shared Zoho API credentials', seen:true, created:d(-20), dueKind:'Finalized',
      docs:[{name:'BRD',url:'https://onedrive.example.com/blueorbit-zoho-brd'}],
      notes:[{author:'Abhinav',body:'Blocked — chased client twice for credentials.',ts:Date.now()-2592e5}] },
    { client:'Nimbus Foods', owner:'', cat:'Customization', integ:'',
      title:'4-level approval hierarchy', descr:'Add a 4th approval level with department-wise routing to the spend approval flow.',
      reqs:['Add a 4th approval level','Department-wise approval routing','Notify the approver when a spend is pending'],
      prio:'Medium', amount:95000, comm:'Quoted', due:d(22), status:'Proposal sent', rev:'', reason:'', seen:false, created:d(-1), dueKind:'Tentative',
      docs:[{name:'BRD (draft)',url:'https://onedrive.example.com/nimbus-approval-brd'}], notes:[] },
    { client:'Vertex Logistics', owner:'Abhinav', cat:'Customization', integ:'',
      title:'Custom GST report export', descr:'Monthly GST-ready spend export in the format the Vertex finance team needs.',
      reqs:['Monthly GST-ready spend export','Match the Vertex finance team format'],
      prio:'Low', amount:60000, comm:'Paid', due:d(-15), status:'On production', rev:'', reason:'', seen:true, created:d(-40), dueKind:'Finalized',
      docs:[{name:'BRD',url:'https://onedrive.example.com/vertex-gst'}],
      notes:[{author:'Abhinav',body:'Delivered and signed off. Invoice paid.',ts:Date.now()-13e8}] },
    { client:'Kairo Health', owner:'Abhinav', cat:'API integration', integ:'Tally',
      title:'Tally voucher export', descr:'Export monthly Omnicard spends as Tally-compatible vouchers.',
      reqs:['Export monthly spends as Tally-compatible vouchers','Voucher field mapping sheet sign-off'],
      prio:'Medium', amount:140000, comm:'Signed off', due:d(3), status:'On UAT', rev:'', reason:'', seen:true, created:d(-25), dueKind:'Finalized',
      docs:[{name:'BRD',url:'https://onedrive.example.com/kairo-tally'},{name:'Mapping sheet',url:'https://onedrive.example.com/kairo-map'}],
      notes:[{author:'Ankan',body:'UAT started with client finance team.',ts:Date.now()-3456e5}] },
    { client:'Fleetwise Mobility', owner:'', cat:'Customization', integ:'',
      title:'Per-vehicle spend limits', descr:'Add per-vehicle budget limits and alerts to the card controls.',
      reqs:['Per-vehicle budget limits','Alert when a vehicle crosses its limit'],
      prio:'High', amount:175000, comm:'Not quoted yet', due:d(30), status:'Initial discussion', rev:'', reason:'', seen:false, created:today(), dueKind:'Tentative',
      docs:[], notes:[] },
  ];

  for (const p of projects) {
    const r = await pool.query(
      `INSERT INTO projects(client,owner,cat,integ,title,descr,prio,amount,comm,due,status,rev,reason,reqs,due_kind,folder,seen,created)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [p.client,p.owner,p.cat,p.integ,p.title,p.descr,p.prio,p.amount,p.comm,p.due,p.status,p.rev,p.reason,JSON.stringify(p.reqs||[]),p.dueKind||'Tentative',p.folder||'',p.seen,p.created]
    );
    const pid = r.rows[0].id;
    for (const doc of p.docs) await pool.query('INSERT INTO documents(project_id,name,url) VALUES($1,$2,$3)', [pid, doc.name, doc.url]);
    for (const n of p.notes) await pool.query('INSERT INTO notes(project_id,author,body,ts) VALUES($1,$2,$3,$4)', [pid, n.author, n.body, n.ts]);
  }
  console.log('Seeded database with demo users and projects.');
}

module.exports = { pool, init, ROLE_DEFAULTS, DEFAULT_PASSWORD };
