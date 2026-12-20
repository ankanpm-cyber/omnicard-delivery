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
function mapProject(x, docs, notes, brds) {
  const brd = (brds || []).filter(b => b.project_id === x.id).sort((a,b)=>b.id-a.id)[0];
  return {
    id:x.id, client:x.client, owner:x.owner, cat:x.cat, integ:x.integ, title:x.title, desc:x.descr,
    prio:x.prio, amount:Number(x.amount)||0, comm:x.comm, due:x.due, status:x.status, rev:x.rev,
    reason:x.reason, seen:x.seen, created:x.created,
    brd: brd ? { id:brd.id, filename:brd.filename } : null,
    docs: docs.filter(d => d.project_id === x.id).map(d => ({ name:d.name, url:d.url })),
    notes: notes.filter(n => n.project_id === x.id).map(n => ({ author:n.author, text:n.body, ts:Number(n.ts) }))
                .sort((a,b)=>a.ts-b.ts),
  };
}
async function getProjects() {
  const p = (await pool.query('SELECT * FROM projects ORDER BY id')).rows;
  const docs = (await pool.query('SELECT * FROM documents')).rows;
  const notes = (await pool.query('SELECT * FROM notes')).rows;
  const brds = (await pool.query('SELECT id,project_id,filename FROM brd_files WHERE project_id IS NOT NULL')).rows;
  return p.map(x => mapProject(x, docs, notes, brds));
}
async function getProject(id) {
  const p = (await pool.query('SELECT * FROM projects WHERE id=$1', [id])).rows[0];
  if (!p) return null;
  const docs = (await pool.query('SELECT * FROM documents WHERE project_id=$1', [id])).rows;
  const notes = (await pool.query('SELECT * FROM notes WHERE project_id=$1', [id])).rows;
  const brds = (await pool.query('SELECT id,project_id,filename FROM brd_files WHERE project_id=$1', [id])).rows;
  return mapProject(p, docs, notes, brds);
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
async function upsertProject(id, b) {
  const cat = b.cat || 'Customization';
  const v = [b.client, b.owner||'', cat, cat==='API integration'?(b.integ||''):'', b.title, b.desc||'',
            b.prio||'Medium', Number(b.amount)||0, b.comm||'Quoted', b.due||'', b.status||'Initial discussion', b.rev||'', b.reason||''];
  let pid;
  if (id) {
    await pool.query(`UPDATE projects SET client=$1,owner=$2,cat=$3,integ=$4,title=$5,descr=$6,prio=$7,
      amount=$8,comm=$9,due=$10,status=$11,rev=$12,reason=$13 WHERE id=$14`, [...v, id]);
    pid = id;
  } else {
    const r = await pool.query(`INSERT INTO projects(client,owner,cat,integ,title,descr,prio,amount,comm,due,status,rev,reason,seen,created)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,false,$14) RETURNING id`,
      [...v, new Date().toISOString().slice(0,10)]);
    pid = r.rows[0].id;
  }
  await pool.query('DELETE FROM documents WHERE project_id=$1', [pid]);
  for (const doc of (b.docs||[])) if (doc.name || doc.url)
    await pool.query('INSERT INTO documents(project_id,name,url) VALUES($1,$2,$3)', [pid, doc.name||'', doc.url||'']);
  if (b.brdFileId) await attachBrd(pid, b.brdFileId);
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

/* ---------- projects ---------- */
app.get('/api/projects', auth, async (req, res) => res.json(await getProjects()));

app.post('/api/projects', auth, perm('add'), async (req, res) => {
  if (!req.body.client || !req.body.title || !req.body.due)
    return res.status(400).json({ error: 'Customer, requirement name and delivery date are required' });
  res.json(await upsertProject(null, req.body));
});
app.put('/api/projects/:id', auth, perm('edit'), async (req, res) => res.json(await upsertProject(+req.params.id, req.body)));

app.patch('/api/projects/:id', auth, perm('edit'), async (req, res) => {
  const id = +req.params.id, fields = [], vals = []; let i = 1;
  for (const k of ['status','rev','reason']) if (k in req.body) { fields.push(`${k}=$${i++}`); vals.push(req.body[k]); }
  if (fields.length) { vals.push(id); await pool.query(`UPDATE projects SET ${fields.join(',')} WHERE id=$${i}`, vals); }
  res.json(await getProject(id));
});
app.post('/api/projects/:id/seen', auth, async (req, res) => {
  await pool.query('UPDATE projects SET seen=true WHERE id=$1', [+req.params.id]);
  res.json({ ok: 1 });
});
app.delete('/api/projects/:id', auth, perm('delete'), async (req, res) => {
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
