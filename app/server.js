const express = require('express');
const path = require('path');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { pool, init, ROLE_DEFAULTS, DEFAULT_PASSWORD } = require('./db');
const { sign, auth, perm } = require('./auth');
const { extractFromFile, hasKey } = require('./extract');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// Route hardening: send async errors to the error handler (a 500) instead of crashing the process.
['get','post','put','patch','delete'].forEach(m => {
  const orig = app[m].bind(app);
  app[m] = (p, ...hs) => orig(p, ...hs.map(h =>
    (typeof h === 'function' && h.length < 4)
      ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
      : h));
});
process.on('unhandledRejection', e => console.error('unhandledRejection:', e && e.message ? e.message : e));

const sanitize = u => ({ id:u.id, name:u.name, email:u.email, role:u.role, perms:u.perms, active:u.active });

/* ---------- helpers ---------- */
function mapProject(x, docs, notes, brds, files) {
  const brd = (brds || []).filter(b => b.project_id === x.id).sort((a,b)=>b.id-a.id)[0];
  return {
    id:x.id, client:x.client, owner:x.owner, cat:x.cat, integ:x.integ, title:x.title, desc:x.descr,
    prio:x.prio, amount:Number(x.amount)||0, amountMonthly:Number(x.amount_monthly)||0, amountYearly:Number(x.amount_yearly)||0, comm:x.comm, due:x.due, status:x.status, rev:x.rev,
    reason:x.reason, seen:x.seen, created:x.created, creator:x.creator||'', dueKind:x.due_kind||'Tentative', folder:x.folder||'',
    deletedAt:x.deleted_at||null,
    reqs: Array.isArray(x.reqs) ? x.reqs : [],
    brd: brd ? { id:brd.id, filename:brd.filename } : null,
    files: (files || []).filter(f => f.project_id === x.id).map(f => ({ id:f.id, filename:f.filename })),
    docs: docs.filter(d => d.project_id === x.id).map(d => ({ name:d.name, url:d.url })),
    notes: notes.filter(n => n.project_id === x.id).map(n => ({ author:n.author, text:n.body, ts:Number(n.ts) }))
                .sort((a,b)=>a.ts-b.ts),
  };
}
async function getProjects(deleted = false, user = null) {
  const p = (await pool.query(`SELECT * FROM projects WHERE deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'} ORDER BY id`)).rows;
  const docs = (await pool.query('SELECT * FROM documents')).rows;
  const notes = (await pool.query('SELECT * FROM notes')).rows;
  const brds = (await pool.query('SELECT id,project_id,filename FROM brd_files WHERE project_id IS NOT NULL')).rows;
  const files = (await pool.query('SELECT id,project_id,filename FROM doc_files WHERE project_id IS NOT NULL')).rows;
  let list = p.map(x => mapProject(x, docs, notes, brds, files));
  // Own-only users (Sales) see only the leads they created.
  if (user && user.perms && user.perms.ownonly) list = list.filter(pr => pr.creator === user.name);
  return list;
}
async function getProject(id) {
  const p = (await pool.query('SELECT * FROM projects WHERE id=$1', [id])).rows[0];
  if (!p) return null;
  const docs = (await pool.query('SELECT * FROM documents WHERE project_id=$1', [id])).rows;
  const notes = (await pool.query('SELECT * FROM notes WHERE project_id=$1', [id])).rows;
  const brds = (await pool.query('SELECT id,project_id,filename FROM brd_files WHERE project_id=$1', [id])).rows;
  const files = (await pool.query('SELECT id,project_id,filename FROM doc_files WHERE project_id=$1', [id])).rows;
  return mapProject(p, docs, notes, brds, files);
}
// Attach a staged BRD file (project_id NULL) to a project; keep only the latest per project.
async function attachBrd(pid, brdFileId) {
  const fid = parseInt(brdFileId, 10);
  if (!pid || !fid) return;
  const r = await pool.query('SELECT id FROM brd_files WHERE id=$1 AND project_id IS NULL', [fid]);
  if (!r.rows.length) return;
  await pool.query('DELETE FROM brd_files WHERE project_id=$1', [pid]);
  await pool.query('UPDATE brd_files SET project_id=$1 WHERE id=$2', [pid, fid]);
}
// Own-only users may touch only the leads they created.
async function canTouch(req, pid) {
  if (!req.user.perms || !req.user.perms.ownonly) return true;
  const r = await pool.query('SELECT creator FROM projects WHERE id=$1', [pid]);
  return !!(r.rows[0] && r.rows[0].creator === req.user.name);
}
async function upsertProject(id, b, creatorName) {
  const cat = b.cat || 'Customization';
  const hasApi = cat !== 'Customization'; // 'API integration' or 'Customization + API integration'
  const reqArr = Array.isArray(b.reqs) ? b.reqs.map(r => (r && typeof r === 'object')
      ? { text: String(r.text||'').trim(), once: Number(r.once)||0, monthly: Number(r.monthly)||0, yearly: Number(r.yearly)||0 }
      : { text: String(r||'').trim(), once: 0, monthly: 0, yearly: 0 }
    ).filter(r => r.text) : [];
  const reqs = JSON.stringify(reqArr);
  const dueKind = b.dueKind === 'Finalized' ? 'Finalized' : 'Tentative';
  const folder = (b.folder || '').trim();
  // If any requirement carries a commercial, the deliverable total = sum of the requirements; otherwise use the sent totals.
  const reqMoney = reqArr.some(r => r.once || r.monthly || r.yearly);
  const amtOnce = reqMoney ? reqArr.reduce((s,r)=>s+r.once,0) : (Number(b.amount)||0);
  const amtM = reqMoney ? reqArr.reduce((s,r)=>s+r.monthly,0) : (Number(b.amountMonthly)||0);
  const amtY = reqMoney ? reqArr.reduce((s,r)=>s+r.yearly,0) : (Number(b.amountYearly)||0);
  const v = [b.client||'', b.owner||'', cat, hasApi?(b.integ||''):'', b.title, b.desc||'',
            b.prio||'Medium', amtOnce, b.comm||'Not quoted yet', b.due||'', b.status||'Initial discussion', b.rev||'', b.reason||''];
  let pid;
  if (id) {
    await pool.query(`UPDATE projects SET client=$1,owner=$2,cat=$3,integ=$4,title=$5,descr=$6,prio=$7,
      amount=$8,comm=$9,due=$10,status=$11,rev=$12,reason=$13,reqs=$14,due_kind=$15,folder=$16,amount_monthly=$17,amount_yearly=$18 WHERE id=$19`,
      [...v, reqs, dueKind, folder, amtM, amtY, id]);
    pid = id;
  } else {
    const r = await pool.query(`INSERT INTO projects(client,owner,cat,integ,title,descr,prio,amount,comm,due,status,rev,reason,reqs,due_kind,folder,amount_monthly,amount_yearly,seen,created,creator)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,false,$19,$20) RETURNING id`,
      [...v, reqs, dueKind, folder, amtM, amtY, new Date().toISOString().slice(0,10), creatorName || 'Ankan']);
    pid = r.rows[0].id;
  }
  await pool.query('DELETE FROM documents WHERE project_id=$1', [pid]);
  for (const doc of (b.docs||[])) if (doc.name || doc.url)
    await pool.query('INSERT INTO documents(project_id,name,url) VALUES($1,$2,$3)', [pid, doc.name||'', doc.url||'']);
  if (b.brdFileId) await attachBrd(pid, b.brdFileId);
  // attach any staged uploaded documents (project_id was NULL)
  const uploadIds = Array.isArray(b.uploadIds) ? b.uploadIds.map(n => parseInt(n,10)).filter(Boolean) : [];
  for (const fid of uploadIds)
    await pool.query('UPDATE doc_files SET project_id=$1 WHERE id=$2 AND project_id IS NULL', [pid, fid]);
  return getProject(pid);
}

/* ---------- auth ---------- */
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body || {};
  const { rows } = await pool.query('SELECT * FROM users WHERE lower(email)=lower($1)', [email || '']);
  const u = rows[0];
  if (!u || !u.active || !bcrypt.compareSync(password || '', u.password_hash))
    return res.status(401).json({ error: 'Invalid email or password' });
  res.json({ token: sign(u), user: sanitize(u) });
});
app.get('/api/me', auth, (req, res) => res.json(sanitize(req.user)));

// Change your own password (any signed-in user; must confirm current password).
app.post('/api/me/password', auth, async (req, res) => {
  const current = (req.body && req.body.current) || '';
  const next = (req.body && req.body.next) || '';
  if (String(next).length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!rows[0] || !bcrypt.compareSync(current, rows[0].password_hash))
    return res.status(400).json({ error: 'Current password is incorrect' });
  await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [bcrypt.hashSync(next, 10), req.user.id]);
  res.json({ ok: true });
});

/* ---------- projects ---------- */
app.get('/api/projects', auth, async (req, res) => res.json(await getProjects(false, req.user)));

app.post('/api/projects', auth, perm('add'), async (req, res) => {
  if (!req.body.title || !String(req.body.title).trim())
    return res.status(400).json({ error: 'Deliverable name is required' });
  res.json(await upsertProject(null, req.body, req.user.name));
});
app.put('/api/projects/:id', auth, perm('edit'), async (req, res) => {
  if (!(await canTouch(req, +req.params.id))) return res.status(403).json({ error: 'You can only edit leads you created' });
  await upsertProject(+req.params.id, req.body);
  // Only admins (manage) may reassign who created a lead.
  if (req.user.perms.manage && typeof req.body.creator === 'string' && req.body.creator.trim())
    await pool.query('UPDATE projects SET creator=$1 WHERE id=$2', [req.body.creator.trim(), +req.params.id]);
  res.json(await getProject(+req.params.id));
});

app.patch('/api/projects/:id', auth, perm('edit'), async (req, res) => {
  if (!(await canTouch(req, +req.params.id))) return res.status(403).json({ error: 'You can only edit leads you created' });
  const id = +req.params.id, fields = [], vals = []; let i = 1;
  for (const k of ['status','rev','reason']) if (k in req.body) { fields.push(`${k}=$${i++}`); vals.push(req.body[k]); }
  if (fields.length) { vals.push(id); await pool.query(`UPDATE projects SET ${fields.join(',')} WHERE id=$${i}`, vals); }
  res.json(await getProject(id));
});
app.post('/api/projects/:id/seen', auth, async (req, res) => {
  await pool.query('UPDATE projects SET seen=true WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});
// Deleted items (trash) — only users with the delete permission.
app.get('/api/projects/deleted', auth, perm('delete'), async (req, res) => res.json(await getProjects(true)));
// Soft delete: move to Deleted items (recoverable).
app.delete('/api/projects/:id', auth, perm('delete'), async (req, res) => {
  await pool.query('UPDATE projects SET deleted_at=now() WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});
// Restore from Deleted items.
app.post('/api/projects/:id/restore', auth, perm('delete'), async (req, res) => {
  await pool.query('UPDATE projects SET deleted_at=NULL WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});
// Permanently remove (cannot be undone) — children cascade via FK.
app.delete('/api/projects/:id/permanent', auth, perm('delete'), async (req, res) => {
  await pool.query('DELETE FROM projects WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});
app.post('/api/projects/:id/notes', auth, async (req, res) => {
  if (!req.user.perms.add && !req.user.perms.edit) return res.status(403).json({ error: 'You have view-only access' });
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty note' });
  await pool.query('INSERT INTO notes(project_id,author,body,ts) VALUES($1,$2,$3,$4)',
    [+req.params.id, req.user.name, text, Date.now()]);
  res.json(await getProject(+req.params.id));
});

/* ---------- BRD upload + auto-capture ---------- */
app.get('/api/extract/status', auth, (req, res) => res.json({ ai: hasKey() }));

app.post('/api/extract', auth, (req, res) => {
  if (!req.user.perms.add && !req.user.perms.edit)
    return res.status(403).json({ error: 'You have view-only access' });
  upload.single('file')(req, res, async (uErr) => {
    if (uErr) return res.status(400).json({ error: uErr.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 15 MB' : 'Upload failed' });
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    const { originalname, mimetype, buffer } = req.file;
    try {
      // stage the file (project_id stays NULL until the requirement is saved)
      const ins = await pool.query(
        'INSERT INTO brd_files(project_id,filename,mime,data,uploaded_by,uploaded) VALUES(NULL,$1,$2,$3,$4,$5) RETURNING id',
        [originalname, mimetype, buffer, req.user.name, new Date().toISOString().slice(0,10)]);
      const fileId = ins.rows[0].id;
      let result;
      try { result = await extractFromFile(buffer, originalname, mimetype); }
      catch (e) { console.error('extract error:', e.message); result = { ok:false, fields:{}, note:'Could not read the document automatically — the file is attached; please fill the fields manually.' }; }
      res.json({ fileId, filename: originalname, fields: result.fields || {}, note: result.note || '', ai: hasKey() });
    } catch (e) { console.error(e); res.status(500).json({ error: 'Could not process the file' }); }
  });
});

// Upload a project document from the user's PC (stored, no AI). Returns a staged file id.
app.post('/api/upload', auth, (req, res) => {
  if (!req.user.perms.add && !req.user.perms.edit)
    return res.status(403).json({ error: 'You have view-only access' });
  upload.single('file')(req, res, async (uErr) => {
    if (uErr) return res.status(400).json({ error: uErr.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 15 MB' : 'Upload failed' });
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    const { originalname, mimetype, buffer } = req.file;
    const ins = await pool.query(
      'INSERT INTO doc_files(project_id,filename,mime,data,uploaded_by,uploaded) VALUES(NULL,$1,$2,$3,$4,$5) RETURNING id',
      [originalname, mimetype, buffer, req.user.name, new Date().toISOString().slice(0,10)]);
    res.json({ fileId: ins.rows[0].id, filename: originalname });
  });
});

app.get('/api/files/:id', auth, async (req, res) => {
  const r = await pool.query('SELECT filename,mime,data FROM doc_files WHERE id=$1', [+req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'File not found' });
  const f = r.rows[0];
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${(f.filename||'file').replace(/[^\w.\- ]/g,'_')}"`);
  res.send(f.data);
});

app.delete('/api/files/:id', auth, async (req, res) => {
  if (!req.user.perms.add && !req.user.perms.edit) return res.status(403).json({ error: 'You have view-only access' });
  await pool.query('DELETE FROM doc_files WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});

app.get('/api/projects/:id/brd', auth, async (req, res) => {
  const r = await pool.query('SELECT filename,mime,data FROM brd_files WHERE project_id=$1 ORDER BY id DESC LIMIT 1', [+req.params.id]);
  if (!r.rows.length) return res.status(404).json({ error: 'No BRD file for this project' });
  const f = r.rows[0];
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${(f.filename||'brd').replace(/[^\w.\- ]/g,'_')}"`);
  res.send(f.data);
});

/* ---------- users (admin) ---------- */
app.get('/api/users', auth, async (req, res) => {
  const { rows } = await pool.query('SELECT id,name,email,role,perms,active FROM users ORDER BY id');
  res.json(rows);
});
app.post('/api/users', auth, perm('manage'), async (req, res) => {
  const { name, email, role, perms, active } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'Name and email are required' });
  const hash = bcrypt.hashSync(req.body.password || DEFAULT_PASSWORD, 10);
  try {
    const r = await pool.query(
      'INSERT INTO users(name,email,role,perms,active,password_hash) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,email,role,perms,active',
      [name, email, role, JSON.stringify(perms || ROLE_DEFAULTS[role] || {}), active !== false, hash]);
    res.json(r.rows[0]);
  } catch (e) { res.status(400).json({ error: 'A user with that email already exists' }); }
});
app.put('/api/users/:id', auth, perm('manage'), async (req, res) => {
  const { name, email, role, perms, active } = req.body;
  await pool.query('UPDATE users SET name=$1,email=$2,role=$3,perms=$4,active=$5 WHERE id=$6',
    [name, email, role, JSON.stringify(perms || {}), active !== false, +req.params.id]);
  if (req.body.password) await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2',
    [bcrypt.hashSync(req.body.password, 10), +req.params.id]);
  res.json({ ok: 1 });
});
app.delete('/api/users/:id', auth, perm('manage'), async (req, res) => {
  if (+req.params.id === req.user.id) return res.status(400).json({ error: "You can't remove your own account" });
  await pool.query('DELETE FROM users WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });

const PORT = process.env.PORT || 5200;
init()
  .then(() => app.listen(PORT, () => console.log('Omnicard Delivery Console running on port ' + PORT)))
  .catch(e => { console.error('Startup failed:', e); process.exit(1); });
