import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import morgan from 'morgan';
import { config, PROJECT_ROOT } from './config.js';
import { pool } from './db.js';
import { loadUser } from './middleware/auth.js';
import { SESSION_COOKIE } from './utils/session.js';
import { csrfProtection } from './utils/csrf.js';
import { loadHealthKeys } from './utils/healthCrypto.js';
import { errorHandler } from './utils/http.js';

import authRoutes from './routes/auth.js';
import planRoutes from './routes/plans.js';
import userRoutes from './routes/users.js';
import trainerRoutes from './routes/trainers.js';
import membershipRoutes from './routes/memberships.js';
import paymentRoutes from './routes/payments.js';
import classRoutes from './routes/classes.js';
import availabilityRoutes from './routes/availability.js';
import ptSessionRoutes from './routes/ptSessions.js';
import clientRoutes from './routes/clients.js';
import workoutPlanRoutes from './routes/workoutPlans.js';
import sessionNoteRoutes from './routes/sessionNotes.js';
import progressRoutes from './routes/progress.js';
import healthRoutes from './routes/health.js';
import messageRoutes from './routes/messages.js';
import certificationRoutes from './routes/certifications.js';
import checkinRoutes from './routes/checkins.js';
import assignmentRoutes from './routes/assignments.js';
import adminRoutes from './routes/admin.js';

// SEC-11: refuse to start without a valid health-data encryption key.
try {
  const { currentId, keyIds } = loadHealthKeys();
  console.log(`Health data encryption key loaded (current key id: ${currentId}${keyIds.length > 1 ? `, ${keyIds.length - 1} old key(s) for decryption` : ''})`);
} catch (err) {
  console.error(`Refusing to start: ${err.message}.`);
  console.error('Set HEALTH_DATA_KEY in .env.local, e.g. generate one with:');
  console.error(`  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`);
  process.exit(1);
}

const app = express();
const PgSession = connectPgSimple(session);

// SEC-01: X-Forwarded-For is only trusted when TRUST_PROXY is configured
// (i.e. a real reverse proxy sets it). Otherwise req.ip is the socket address,
// so clients cannot spoof their IP to get around the per-IP rate limit.
app.set('trust proxy', config.trustProxy);

// v2 (missing security headers): set standard security headers on every response
// with Helmet 8.3.0 (MIT), and stop leaking the framework (X-Powered-By). The CSP
// is tuned for the Vite-built React client that this server serves from
// client/dist in production; everything (scripts, styles, images, API calls,
// uploaded files) is same-origin, so the policy is 'self' plus:
//   - style-src 'unsafe-inline': React sets inline style attributes (style={{...}}),
//     which the browser blocks under a strict style-src. Inline styles cannot run
//     scripts, so this is low risk; scripts stay locked to 'self'.
//   - img-src data:: small inline data: URIs (icons) used by the client.
//   - no 'upgrade-insecure-requests': we run local HTTP in development, and that
//     directive would force every request to HTTPS and break it.
// HSTS is only sent over HTTPS (production); on local HTTP it is disabled so it
// cannot pin developers' browsers to HTTPS.
app.disable('x-powered-by');
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'],
        'font-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'upgrade-insecure-requests': null,
      },
    },
    frameguard: { action: 'deny' }, // X-Frame-Options: DENY
    referrerPolicy: { policy: 'no-referrer' },
    hsts: config.cookieSecure ? { maxAge: 31536000, includeSubDomains: true } : false,
  }),
);

app.use(morgan('dev'));
app.use(express.json());
app.use((req, res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});

app.use(
  session({
    store: new PgSession({
      pool,
      schemaName: 'gym_v2',
      tableName: 'user_sessions',
      createTableIfMissing: false,
    }),
    name: SESSION_COOKIE,
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    // SEC-05: the idle and absolute timeouts are enforced server-side in loadUser
    // (middleware/auth.js) from timestamps stored in the session, so a cookie that is
    // still held by the browser is refused once either limit has passed.
    cookie: {
      httpOnly: true, // not readable from JavaScript
      sameSite: 'strict', // never sent on cross-site requests
      secure: config.cookieSecure, // HTTPS-only when NODE_ENV=production
      maxAge: config.sessionAbsoluteMs,
    },
  }),
);

app.use(loadUser);

// SEC-06: every POST/PUT/PATCH/DELETE under /api needs a valid CSRF token.
// Runs before all routers (and before multer), so a rejected request does nothing.
app.use('/api', csrfProtection);

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/users', userRoutes);
app.use('/api/trainers', trainerRoutes);
app.use('/api/memberships', membershipRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/classes', classRoutes);
app.use('/api/availability', availabilityRoutes);
app.use('/api/pt-sessions', ptSessionRoutes);
app.use('/api/clients', clientRoutes);
app.use('/api/workout-plans', workoutPlanRoutes);
app.use('/api/session-notes', sessionNoteRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/health-questionnaire', healthRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/certifications', certificationRoutes);
app.use('/api/checkins', checkinRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/admin', adminRoutes);

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// In production, serve the built React app (client/dist) and let it handle routing.
const clientDist = path.join(PROJECT_ROOT, 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(clientDist, 'index.html')));
}

app.use(errorHandler);

app.listen(config.port, () => {
  console.log(`Crunch Gym API listening on http://localhost:${config.port}`);
});
