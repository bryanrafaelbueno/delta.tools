import { Router } from 'express';
import { db, persistNow } from '../db.js';
import { hashPassword, verifyPassword, createSession, userFromToken, publicUser } from '../auth.js';
import { createRateLimiter } from '../rate-limit.js';

export const authRouter = Router();

const registerLimit = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: 'too many registration attempts — try again later',
});
const loginLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 20,
  message: 'too many login attempts — try again shortly',
});

const USERNAME_RE = /^[a-zA-Z0-9_.-]+$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 256;

authRouter.post('/register', registerLimit, async (req, res) => {
  const { username, password } = req.body ?? {};
  if (!username || typeof username !== 'string' || username.length < 3 || username.length > 24) {
    return res.status(400).json({ error: 'Username must be 3-24 characters' });
  }
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username can only contain letters, numbers, . _ -' });
  }
  if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    return res.status(400).json({ error: `Password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters` });
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) return res.status(409).json({ error: 'Username is already taken' });

  const { salt, hash } = hashPassword(password);
  const info = db.prepare('INSERT INTO users (username, password_hash, salt) VALUES (?, ?, ?)').run(username, hash, salt);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  await persistNow();
  const token = createSession(user.id);
  res.status(201).json({ token, user: publicUser(user) });
});

authRouter.post('/login', loginLimit, (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Username and password are required' });
  }
  if (username.length > 64 || password.length > PASSWORD_MAX) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user) {
    // Burn comparable CPU for unknown usernames so timing does not reveal
    // whether an account exists.
    try {
      hashPassword(password);
    } catch {
      // ignore
    }
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  if (!verifyPassword(password, user.salt, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  const token = createSession(user.id);
  res.json({ token, user: publicUser(user) });
});

authRouter.get('/me', (req, res) => {
  const user = userFromToken(req.headers.authorization?.replace(/^Bearer /, ''));
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  res.json({ user });
});
