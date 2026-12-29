// Small best-effort in-memory rate limiter. Serverless deployments should
// additionally enforce limits at the edge; this still meaningfully slows
// brute-force, write-amplification and warmup abuse per instance.

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  // Only trust the header when the deployment tells us there is a trusted
  // reverse proxy in front (Vercel always is). The right-most entry is the
  // one appended by the trusted proxy; client-supplied entries sit before it.
  if ((process.env.VERCEL || process.env.TRUST_PROXY === '1') && typeof forwarded === 'string') {
    const parts = forwarded.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({
  windowMs,
  max,
  key = clientIp,
  maxBuckets = 10_000,
  message = 'too many requests — try again shortly',
}) {
  const buckets = new Map();
  let lastSweep = 0;

  return function rateLimit(req, res, next) {
    const now = Date.now();
    if (now - lastSweep >= windowMs) {
      for (const [k, bucket] of buckets) {
        if (now - bucket.start >= windowMs) buckets.delete(k);
      }
      lastSweep = now;
    }
    // Hard cap so a flood of bogus keys cannot grow the map without bound.
    if (buckets.size >= maxBuckets) buckets.clear();

    const k = key(req);
    let bucket = buckets.get(k);
    if (!bucket || now - bucket.start >= windowMs) {
      bucket = { start: now, count: 0 };
      buckets.set(k, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000))));
      res.status(429).json({ error: message });
      return;
    }
    next();
  };
}
