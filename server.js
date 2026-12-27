import http from 'node:http';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveAllowedOrigin } from './backend/worker/src/config/cors.js';
import { resolveRuntimeEnv, getEnvFileName, validateStagingEnv, validateStagingManifest } from './backend/worker/src/config/envGuard.js';

// Load .env.staging (for staging) or .env (for dev/prod) automatically
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const runtimeEnv = resolveRuntimeEnv(process.env);
const envPath = path.join(__dirname, getEnvFileName(runtimeEnv));
if (fs.existsSync(envPath)) {
  try {
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
    } else {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const idx = trimmed.indexOf('=');
          if (idx !== -1) {
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim();
            if (!process.env[key]) process.env[key] = val;
          }
        }
      }
    }
  } catch (e) { }
}

import worker from './backend/worker/src/index.js';
import { createRemoteD1 } from './backend/worker/src/adapters/remoteD1.js';
import { createRemoteR2 } from './backend/worker/src/adapters/remoteR2.js';

if (runtimeEnv === 'staging') {
  validateStagingEnv(process.env);
  const manifestPath = process.env.STAGING_MANIFEST_PATH
    ? path.resolve(__dirname, process.env.STAGING_MANIFEST_PATH)
    : path.join(__dirname, 'staging.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Staging startup aborted: staging resource manifest not found at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  validateStagingManifest(process.env, manifest);
}

const PORT = process.env.PORT || 8500;

const env = {
  DB: createRemoteD1({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    databaseId: process.env.CLOUDFLARE_DATABASE_ID,
    apiToken: process.env.CLOUDFLARE_D1_API_TOKEN
  }),
  DOCUMENTS: createRemoteR2(runtimeEnv === 'staging' ? process.env.R2_DOCUMENTS_BUCKET : (process.env.R2_DOCUMENTS_BUCKET || 'blintzy-documents-dev'), {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: process.env.CLOUDFLARE_R2_API_TOKEN
  }),
  CUSTOM_UPLOADS: createRemoteR2(runtimeEnv === 'staging' ? process.env.R2_BUCKET_NAME_CUSTOM_UPLOADS : (process.env.R2_BUCKET_NAME_CUSTOM_UPLOADS || 'blintzy-documents-dev'), {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: process.env.CLOUDFLARE_R2_API_TOKEN
  }),
  PUBLIC_MEDIA: createRemoteR2(runtimeEnv === 'staging' ? process.env.R2_PUBLIC_MEDIA_BUCKET : (process.env.R2_PUBLIC_MEDIA_BUCKET || 'blintzy-public-media-preview'), {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: process.env.CLOUDFLARE_R2_API_TOKEN
  }),
  CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
  CLOUDFLARE_DATABASE_ID: process.env.CLOUDFLARE_DATABASE_ID,
  CLOUDFLARE_D1_API_TOKEN: process.env.CLOUDFLARE_D1_API_TOKEN,
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  PAYMENT_MODE: process.env.PAYMENT_MODE || 'razorpay',
  CRON_SECRET: process.env.CRON_SECRET,
  // Fail-closed: on Vercel default to production so dev auth/mock-payment bypasses can never be active by accident
  ENVIRONMENT: process.env.ENVIRONMENT || ((process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') ? 'production' : 'development'),
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID,
  FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL,
  FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY,
  FIREBASE_SERVICE_ACCOUNT_KEY: process.env.FIREBASE_SERVICE_ACCOUNT_KEY
};

// Hard limits so one bad/huge request can never exhaust memory or hold a socket forever
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES) || 30 * 1024 * 1024;

// A stray error must be logged, not take the whole server (and every user) down
process.on('uncaughtException', (err) => console.error('[uncaughtException]', err));
process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason));

const server = http.createServer(async (req, res) => {
  const allowedOrigin = resolveAllowedOrigin(req.headers.origin, process.env);
  if (allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Cookie, X-Device-Id');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Max-Age', '86400');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const fullUrl = `http://${req.headers.host || 'localhost:' + PORT}${req.url}`;

    let bodyBuffer = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const chunks = [];
      let received = 0;
      for await (const chunk of req) {
        received += chunk.length;
        if (received > MAX_BODY_BYTES) {
          res.statusCode = 413;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      }
      if (chunks.length > 0) {
        bodyBuffer = Buffer.concat(chunks);
      }
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value) {
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, v);
        } else {
          headers.set(key, value);
        }
      }
    }

    const webRequest = new Request(fullUrl, {
      method: req.method,
      headers,
      body: bodyBuffer,
      duplex: 'half'
    });

    // Developer shortcuts (dev_admin / test_student_* tokens, mock payments) only work for a caller ON this machine.
    // Anything arriving through a proxy / from another address always runs in production mode, even if ENVIRONMENT
    // was left as "development" by mistake on a server.
    const remote = req.socket?.remoteAddress || '';
    const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) && !req.headers['x-forwarded-for'] && process.env.VERCEL !== '1';
    const reqEnv = (env.ENVIRONMENT === 'development' && !isLoopback) ? { ...env, ENVIRONMENT: 'production', PAYMENT_MODE: env.PAYMENT_MODE === 'mock' ? 'razorpay' : env.PAYMENT_MODE } : env;

    const ctx = {
      waitUntil: (p) => Promise.resolve(p).catch((e) => console.error('waitUntil task failed:', e?.message || e)),
      passThroughOnException: () => { }
    };

    const webResponse = await worker.fetch(webRequest, reqEnv, ctx);

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((val, key) => {
      res.setHeader(key, val);
    });

    if (webResponse.body) {
      const rs = Readable.fromWeb(webResponse.body);
      rs.on('error', () => res.destroy());
      rs.pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    console.error('Server error:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: env.ENVIRONMENT === 'development' ? (err.message || 'Internal Server Error') : 'Internal Server Error' }));
  }
});

server.requestTimeout = 60_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;
server.maxHeadersCount = 100;

if (process.env.VERCEL !== '1') {
  server.listen(PORT, () => {
    console.log(`\n🚀 BLINTZY Backend running on http://localhost:${PORT}`);
    console.log(`🔗 Connected directly to Cloudflare D1 (${env.DB ? 'Active' : 'Offline'}) & R2 via .env credentials`);
    console.log(`⚡ Zero Wrangler dependency\n`);

    // Run temporary document cleanup every hour
    setInterval(() => {
      const scheduledCtx = {
        waitUntil: (p) => Promise.resolve(p).catch((e) => console.error('waitUntil task failed:', e?.message || e)),
        passThroughOnException: () => {}
      };
      worker.scheduled({ cron: '0 * * * *', scheduledTime: Date.now() }, env, scheduledCtx)
        .catch(err => console.error('Scheduled cleanup failed:', err));
    }, 60 * 60 * 1000);
  });
}

export default server;

