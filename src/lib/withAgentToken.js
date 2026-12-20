import { LIMITS, limitKeys, checkLimit, recordFailure, sendTooMany } from './auth-limit';
import { clientIp } from './request-network';
import { bearerFromHeaders, verifyAgentToken } from './agent-tokens';

/**
 * Wraps a read-only agent endpoint. Accepts only GET (and HEAD), authenticates
 * with an agent bearer token, and never sets req.user, so a token can't be used
 * on any dashboard or write route. Sets req.agent = { siteId, tokenId }.
 */
export function withAgentToken(handler) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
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

    // ?site= is optional; when given it must match the token's site.
    const requested = req.query?.site;
    if (requested != null && requested !== '' && String(requested) !== String(agent.siteId)) {
      return res.status(403).json({ error: 'This token is not valid for that site' });
    }

    req.agent = agent;
    try {
      return await handler(req, res);
    } catch (err) {
      console.error('Agent API error:', err);
      return res.status(500).json({ error: 'Failed to load data' });
    }
  };
}
