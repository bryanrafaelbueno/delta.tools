import { Router } from 'express';
import { db, persistNow } from '../db.js';
import { userFromToken } from '../auth.js';
import { validatePlugin, DEFAULT_ICON } from '../plugin-validation.js';
import { createRateLimiter } from '../rate-limit.js';

export const pluginsRouter = Router();

const installLimit = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  message: 'too many install requests — try again shortly',
});

function rowToPlugin(row) {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    description: row.description,
    author: row.author,
    icon: row.icon,
    inputs: JSON.parse(row.inputs),
    outputs: JSON.parse(row.outputs),
    entry: row.entry,
    downloads: row.downloads,
    iconColor: row.icon_color || undefined,
    status: row.status,
    created_at: row.created_at,
  };
}

// Public marketplace: only approved plugins
pluginsRouter.get('/', (_req, res) => {
  const rows = db
    .prepare("SELECT * FROM plugins WHERE status = 'approved' ORDER BY created_at DESC")
    .all();
  res.json({ plugins: rows.map(rowToPlugin) });
});

pluginsRouter.get('/:id', (req, res) => {
  const row = db
    .prepare("SELECT * FROM plugins WHERE id = ? AND status = 'approved'")
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Plugin not found' });
  res.json({ plugin: rowToPlugin(row) });
});

pluginsRouter.post('/', async (req, res) => {
  const user = userFromToken(req.headers.authorization?.replace(/^Bearer /, ''));
  if (!user) return res.status(401).json({ error: 'Sign in to publish plugins' });

  const { id, name, version, description, icon, iconColor, inputs, outputs, entry, _delete } = req.body ?? {};

  if (_delete) {
    const existing = db.prepare('SELECT * FROM plugins WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Plugin not found' });
    if (existing.author_id !== user.id) return res.status(403).json({ error: 'Only the author can delete this plugin' });
    db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
    await persistNow();
    return res.json({ ok: true });
  }

  const err = validatePlugin(req.body ?? {});
  if (err) return res.status(400).json({ error: err });

  const existing = db.prepare('SELECT * FROM plugins WHERE id = ?').get(id);
  if (existing) {
    if (existing.author_id !== user.id) {
      return res.status(403).json({ error: 'Plugin id is already taken by another author' });
    }
    // Updates go back to moderation
    db.prepare(
      `UPDATE plugins SET name=?, version=?, description=?, icon=?, icon_color=?, inputs=?, outputs=?, entry=?, status='pending', reviewed_at=NULL, reviewed_by=NULL WHERE id=?`,
    ).run(name, version, description, icon ?? DEFAULT_ICON, iconColor ?? null, JSON.stringify(inputs), JSON.stringify(outputs), entry, id);
    const row = db.prepare('SELECT * FROM plugins WHERE id = ?').get(id);
    await persistNow();
    return res.json({ plugin: rowToPlugin(row) });
  }

  db.prepare(
    `INSERT INTO plugins (id, name, version, description, author, icon, icon_color, inputs, outputs, entry, status, author_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  ).run(id, name, version, description, user.username, icon ?? DEFAULT_ICON, iconColor ?? null, JSON.stringify(inputs), JSON.stringify(outputs), entry, user.id);
  const row = db.prepare('SELECT * FROM plugins WHERE id = ?').get(id);
  await persistNow();
  res.status(201).json({ plugin: rowToPlugin(row) });
});

// Bump download count when an approved plugin is fetched (used by clients on
// install). Pending/rejected plugins cannot be installed or counted.
pluginsRouter.post('/:id/install', installLimit, async (req, res) => {
  const info = db
    .prepare("UPDATE plugins SET downloads = downloads + 1 WHERE id = ? AND status = 'approved'")
    .run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Plugin not found' });
  await persistNow();
  res.json({ ok: true });
});
