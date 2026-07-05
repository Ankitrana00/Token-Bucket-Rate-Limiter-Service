const pool = require('./db');

/**
 * Checks the rate limit for a given client key using an atomic token bucket algorithm in PostgreSQL.
 * 
 * Why this single-query approach avoids race conditions without SELECT FOR UPDATE:
 * 1. Database Row-Level Locks: PostgreSQL automatically acquires an exclusive row-level lock (similar to SELECT FOR UPDATE)
 *    on any row targeted by an UPDATE statement.
 * 2. Serialization: Concurrent requests attempting to update the same client_key will block and queue up, waiting for 
 *    the lock to be released by the active transaction (which is implicit for single statements).
 * 3. Atomic Evaluation: Once the lock is released, the queued transaction resumes and evaluates the WHERE clause 
 *    against the *newly updated* state of the row.
 * 4. Conditional Updates (No Double-Spending): Because the WHERE clause requires the calculated token capacity to be >= 1, 
 *    if a previous transaction consumed the last available token, the condition evaluates to false. The UPDATE affects 0 rows, 
 *    returns nothing, and fails to decrement, completely preventing race conditions and double-spending.
 * 5. Reduced Round-Trips: This combines the read, condition check, and write in one round-trip, significantly improving throughput 
 *    under high concurrency.
 * 
 * @param {string} clientKey - The unique key identifying the client (e.g. IP address or API key).
 * @returns {Promise<{allowed: boolean, remaining: number, limit: number, resetSeconds: number}>}
 */
async function checkRateLimit(clientKey) {
  // 1. Ensure the client exists with default rate limits
  await pool.query(`
    INSERT INTO rate_limits (client_key, tokens, max_tokens, refill_rate, last_refill)
    VALUES ($1, 10, 10, 5, now())
    ON CONFLICT (client_key) DO NOTHING
  `, [clientKey]);

  // 2. Perform the atomic update if a token is available
  const updateQuery = `
    UPDATE rate_limits
    SET 
      tokens = LEAST(max_tokens, tokens + refill_rate * GREATEST(0, EXTRACT(EPOCH FROM (now() - last_refill)))) - 1,
      last_refill = now()
    WHERE client_key = $1
      AND LEAST(max_tokens, tokens + refill_rate * GREATEST(0, EXTRACT(EPOCH FROM (now() - last_refill)))) >= 1
    RETURNING tokens, max_tokens, refill_rate, last_refill;
  `;

  const result = await pool.query(updateQuery, [clientKey]);

  if (result.rowCount > 0) {
    const row = result.rows[0];
    const remaining = parseFloat(row.tokens);
    const maxTokens = parseFloat(row.max_tokens);
    const refillRate = parseFloat(row.refill_rate);

    // Time to fully refill the bucket back to max_tokens
    const resetSeconds = parseFloat(((maxTokens - remaining) / refillRate).toFixed(3));

    return {
      allowed: true,
      remaining: Math.floor(remaining),
      limit: Math.floor(maxTokens),
      resetSeconds: Math.max(0, resetSeconds),
    };
  } else {
    // 3. If update affected 0 rows, limit was exceeded. Query current state to calculate reset time.
    const selectResult = await pool.query(`
      SELECT tokens, max_tokens, refill_rate, last_refill 
      FROM rate_limits 
      WHERE client_key = $1
    `, [clientKey]);

    const row = selectResult.rows[0];
    const tokens = parseFloat(row.tokens);
    const maxTokens = parseFloat(row.max_tokens);
    const refillRate = parseFloat(row.refill_rate);
    const lastRefill = new Date(row.last_refill);

    const elapsed = (Date.now() - lastRefill.getTime()) / 1000;
    const currentTokens = Math.min(maxTokens, tokens + refillRate * Math.max(0, elapsed));

    // Time until at least 1 token is refilled
    const resetSeconds = parseFloat(((1.0 - currentTokens) / refillRate).toFixed(3));

    return {
      allowed: false,
      remaining: 0,
      limit: Math.floor(maxTokens),
      resetSeconds: Math.max(0, resetSeconds),
    };
  }
}

/**
 * Express middleware that applies the checkRateLimit logic using client IP.
 */
const rateLimiter = async (req, res, next) => {
  const clientKey = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';

  try {
    const result = await checkRateLimit(clientKey);

    // Set standard rate limit headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', result.resetSeconds.toString());

    if (result.allowed) {
      next();
    } else {
      res.setHeader('Retry-After', Math.ceil(result.resetSeconds).toString());
      res.status(429).json({
        error: 'Too Many Requests',
        message: 'Rate limit exceeded. Please try again later.',
        limit: result.limit,
        remaining: result.remaining,
        retryAfterSeconds: result.resetSeconds,
      });
    }
  } catch (error) {
    console.error(`[RateLimiter] Error: ${error.message}`);
    // Fail-open strategy: pass to route handler in case of database or application errors
    next();
  }
};

rateLimiter.checkRateLimit = checkRateLimit;
module.exports = rateLimiter;

