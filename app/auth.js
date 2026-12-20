const jwt = require('jsonwebtoken');
const { pool } = require('./db');

const SECRET = process.env.JWT_SECRET || 'dev-omnicard-secret-change-me';

function sign(user) {
  return jwt.sign({ uid: user.id }, SECRET, { expiresIn: '7d' });
}

async function loadUser(id) {
  const { rows } = await pool.query(
    'SELECT id, name, email, role, perms, active FROM users WHERE id = $1', [id]
  );
  return rows[0];
}

async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const { uid } = jwt.verify(token, SECRET);
    const user = await loadUser(uid);
    if (!user || !user.active) return res.status(401).json({ error: 'Session is no longer valid' });
    req.user = user;
    next();
  } catch (e) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function perm(p) {
  return (req, res, next) => {
    if (req.user && req.user.perms && req.user.perms[p]) return next();
    res.status(403).json({ error: 'You do not have permission for this action' });
  };
}

module.exports = { sign, auth, perm, SECRET };
