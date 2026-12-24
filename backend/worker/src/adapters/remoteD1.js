/**
 * Remote D1 Database Adapter
 * Directly connects to Cloudflare D1 via Cloudflare REST API using Cloudflare API Token.
 * Provides identical interface to Cloudflare Worker env.DB binding (prepare, bind, first, all, run, batch, exec).
 */

export function createRemoteD1({
  accountId = process.env.CLOUDFLARE_ACCOUNT_ID,
  databaseId = process.env.CLOUDFLARE_DATABASE_ID,
  apiToken = process.env.CLOUDFLARE_D1_API_TOKEN
} = {}) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  async function executeQuery(sql, params = [], retries = 2) {
    if (process.env.D1_DEBUG === '1') console.log(`[D1_QUERY] ${sql}`);
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ sql, params })
        });

        const data = await res.json();
        if (!res.ok || !data.success) {
          const errMsg = data.errors?.[0]?.message || `D1 query failed with status ${res.status}`;
          throw new Error(`D1_ERROR: ${errMsg}`);
        }

        return data.result?.[0] || { results: [], success: true, meta: {} };
      } catch (err) {
        const isNetworkErr = err.code === 'ECONNRESET' || 
                             err.cause?.code === 'ECONNRESET' || 
                             err.message?.includes('ECONNRESET') ||
                             err.code === 'ETIMEDOUT' ||
                             err.name === 'FetchError' ||
                             err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT' ||
                             err.cause?.name === 'ConnectTimeoutError' ||
                             err.message?.includes('fetch failed') ||
                             err.message?.includes('Timeout');
        if (attempt < retries && isNetworkErr) {
          console.warn(`[D1_RETRY] Retrying D1 query after network error (${attempt + 1}/${retries}): ${err.message}`);
          await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
  }

  async function executeBatch(batch, retries = 2) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ batch })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(`D1_ERROR: ${data.errors?.[0]?.message || `D1 batch failed with status ${res.status}`}`);
        }
        if (!Array.isArray(data.result) || data.result.length !== batch.length) {
          throw new Error('D1_ERROR: unexpected batch response shape');
        }
        return data.result;
      } catch (err) {
        const transient = err.code === 'ECONNRESET' || err.cause?.code === 'ECONNRESET' ||
          err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT' || err.message?.includes('fetch failed');
        // Only retry when the request never reached D1 (connection-level failure) — safe for a transaction.
        if (attempt < retries && transient) {
          await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
  }

  class PreparedStatement {
    constructor(queryStr, params = []) {
      this.queryStr = queryStr;
      this.params = params;
    }

    bind(...params) {
      return new PreparedStatement(this.queryStr, params);
    }

    async first(col) {
      const res = await executeQuery(this.queryStr, this.params);
      const row = res.results?.[0] || null;
      if (col && row) {
        return row[col];
      }
      return row;
    }

    async all() {
      const res = await executeQuery(this.queryStr, this.params);
      return {
        results: res.results || [],
        success: res.success ?? true,
        meta: res.meta || {}
      };
    }

    async run() {
      const res = await executeQuery(this.queryStr, this.params);
      return {
        success: res.success ?? true,
        meta: res.meta || {}
      };
    }

    async raw() {
      const res = await executeQuery(this.queryStr, this.params);
      return (res.results || []).map(r => Object.values(r));
    }
  }

  return {
    prepare(sql) {
      return new PreparedStatement(sql);
    },

    // Atomic: all statements are sent in ONE request using D1's `batch` payload, which Cloudflare
    // executes as a single transaction (all succeed or none are applied).
    async batch(statements) {
      if (!statements || statements.length === 0) return [];
      const out = await executeBatch(statements.map((st) => ({ sql: st.queryStr, params: st.params })));
      return out.map((r) => ({
        results: r?.results || [],
        success: r?.success ?? true,
        meta: r?.meta || {}
      }));
    },

    async exec(sql) {
      return await executeQuery(sql);
    }
  };
}
