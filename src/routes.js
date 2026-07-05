const express = require('express');
const router = express.Router();
const rateLimiter = require('./rateLimiter');
const { checkRateLimit } = rateLimiter;
const pool = require('./db');

// Test endpoint covered by the rate limiter middleware
router.get('/', rateLimiter, (req, res) => {
  res.json({
    status: 'success',
    message: 'Welcome to the Rate Limiter Service API',
  });
});

/**
 * POST /check
 * Checks rate limits for a specific client key.
 */
router.post('/check', async (req, res, next) => {
  try {
    const { client_key } = req.body;

    // Input Validation
    if (!client_key || typeof client_key !== 'string' || client_key.trim() === '') {
      return res.status(400).json({ error: 'client_key is required and must be a non-empty string' });
    }

    const result = await checkRateLimit(client_key);

    // Set standard rate limit headers
    res.setHeader('X-RateLimit-Limit', result.limit.toString());
    res.setHeader('X-RateLimit-Remaining', result.remaining.toString());
    res.setHeader('X-RateLimit-Reset', result.resetSeconds.toString());

    if (result.allowed) {
      return res.status(200).json({ allowed: true });
    } else {
      res.setHeader('Retry-After', Math.ceil(result.resetSeconds).toString());
      return res.status(429).json({ allowed: false });
    }
  } catch (error) {
    next(error);
  }
});

/**
 * POST /admin/limits
 * Upserts custom rate limits for a client and resets their tokens.
 */
router.post('/admin/limits', async (req, res, next) => {
  try {
    const { client_key, max_tokens, refill_rate } = req.body;

    // Input Validation
    if (!client_key || typeof client_key !== 'string' || client_key.trim() === '') {
      return res.status(400).json({ error: 'client_key is required and must be a non-empty string' });
    }
    if (max_tokens === undefined || typeof max_tokens !== 'number' || max_tokens <= 0) {
      return res.status(400).json({ error: 'max_tokens is required and must be a positive number' });
    }
    if (refill_rate === undefined || typeof refill_rate !== 'number' || refill_rate <= 0) {
      return res.status(400).json({ error: 'refill_rate is required and must be a positive number' });
    }

    // Upsert query: Inserts or updates the config, resetting tokens to max_tokens
    const query = `
      INSERT INTO rate_limits (client_key, tokens, max_tokens, refill_rate, last_refill)
      VALUES ($1, $2, $2, $3, now())
      ON CONFLICT (client_key)
      DO UPDATE SET
        max_tokens = EXCLUDED.max_tokens,
        refill_rate = EXCLUDED.refill_rate,
        tokens = EXCLUDED.max_tokens,
        last_refill = now()
      RETURNING client_key, tokens, max_tokens, refill_rate, last_refill;
    `;

    const result = await pool.query(query, [client_key, max_tokens, refill_rate]);
    const updatedConfig = result.rows[0];

    return res.status(200).json({
      client_key: updatedConfig.client_key,
      tokens: parseFloat(updatedConfig.tokens),
      max_tokens: parseFloat(updatedConfig.max_tokens),
      refill_rate: parseFloat(updatedConfig.refill_rate),
      last_refill: updatedConfig.last_refill,
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;

