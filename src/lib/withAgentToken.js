import { LIMITS, limitKeys, checkLimit, recordFailure, sendTooMany } from './auth-limit';
import { clientIp } from './request-network';
import { bearerFromHeaders, verifyAgentToken } from './agent-tokens';

const READ_METHODS = ['GET', 'HEAD'];

/**
 * Wraps an agent endpoint. Authenticates with an agent bearer token and never
 * sets req.user, so a token can't be used on any dashboard route. Sets
 * req.agent = { siteId, tokenId, name, scopes }.
 *
 * By default only GET and HEAD are allowed. `methods` opens more (for example
 * POST or PATCH on the reports endpoints); any method other than GET/HEAD
 * needs a token with the write scope, so read-only tokens can never write.
 */
export function withAgentToken(handler, { methods = READ_METHODS } = {}) {
  const allowed = Array.from(new Set([...READ_METHODS, ...methods.map((m) => m.toUpperCase())]));
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    if (!allowed.includes(req.method)) {
      res.setHeader('Allow', allowed.join(', '));
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const token = bearerFromHeaders(req.headers);
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return res.status(401).json({ error: 'Missing bearer token' });
    }

    // Invalid tokens are limited per IP (60 per 15 minutes), so tokens can't be guessed.
    const ipKeys = limitKeys([{ limit: LIMITS.agentIp, value: clientIp(req) }]);
    const limit = await checkLimit(ipKeys);
    if (limit.limited) return sendTooMany(res, limit.retryAfter);

    let agent;
    try {
      agent = await verifyAgentToken(token);
    } catch (err) {
      console.error('Agent token check failed:', err);
      return res.status(500).json({ error: 'Token check failed' });
    }
    if (!agent) {
      await recordFailure(ipKeys);
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      return res.status(401).json({ error: 'Invalid or revoked token' });
    }

    if (!READ_METHODS.includes(req.method) && !agent.scopes?.includes('write')) {
      res.setHeader('WWW-Authenticate', 'Bearer error="insufficient_scope", scope="write"');
      return res.status(403).json({ error: 'This token is read-only. Create a token with write access in Settings → Agent access.' });
    }

    // ?site= is optional; when given it must match the token's site.
    const requested = req.query?.site;
    if (requested != null && requested !== '' && String(requested) !== String(agent.siteId)) {
      return res.status(403).json({ error: 'This token is not valid for that site' });
    }

    req.agent = agent;
    try {
      return await handler(req, res);
    } catch (err) {
      if (err?.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
      console.error('Agent API error:', err);
      return res.status(500).json({ error: READ_METHODS.includes(req.method) ? 'Failed to load data' : 'Failed to save' });
    }
  };
}
