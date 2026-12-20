import { getDb } from '@/lib/db';
import { verifyPassword, generateToken, setAuthCookie } from '@/lib/auth';
import { clientIp } from '@/lib/request-network';
import {
  LIMITS,
  limitKeys,
  normalizeEmail,
  checkLimit,
  recordFailure,
  clearFailures,
  sendTooMany,
} from '@/lib/auth-limit';

// bcrypt hash (cost 12, same as real passwords) of a random throwaway value.
// Compared against when the email has no account, so a wrong email and a
// wrong password take the same time and give the same answer.
const DUMMY_HASH = '$2b$12$QlgSnjb13YUsXcaY0ozWDuhTX0Fcm2Y7XK8vf3oRDwtgW1ZDICXT.';

const INVALID = 'Invalid email or password';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { email, password } = req.body || {};

  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  try {
    const normalized = normalizeEmail(email);
    const emailKeys = limitKeys([{ limit: LIMITS.email, value: normalized }]);
    const keys = [...emailKeys, ...limitKeys([{ limit: LIMITS.ip, value: clientIp(req) }])];

    // Checked before the password, so a locked email or IP costs no bcrypt
    // work and gets 429 whether or not the account exists.
    const limit = await checkLimit(keys);
    if (limit.limited) return sendTooMany(res, limit.retryAfter);

    const db = await getDb();
    const user = await db
      .prepare('SELECT * FROM users WHERE email = ?')
      .get(normalized);

    // Always run bcrypt, even with no such user.
    const valid = await verifyPassword(password, user?.password_hash || DUMMY_HASH);

    if (!user || !valid) {
      await recordFailure(keys);
      return res.status(401).json({ error: INVALID });
    }

    await clearFailures(emailKeys);

    const token = generateToken(user);
    setAuthCookie(res, token);

    res.status(200).json({
      user: { id: user.id, email: user.email, name: user.name },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
}
