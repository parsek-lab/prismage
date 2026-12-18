import { generateCodeVerifier, generateState } from 'arctic';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { idSchema, passwordLoginSchema } from 'shared';
import { getDb } from '../db/client';
import { sessions } from '../db/schema';
import { audit } from '../lib/audit';
import { getBaseEnv } from '../lib/env';
import { ApiError } from '../lib/errors';
import { body } from '../lib/validation';
import {
  clearCookie,
  cookieOnly,
  cookieOptions,
  requireSession,
  SESSION_COOKIE,
  SESSION_SECONDS,
  type AppEnv,
} from '../lib/session';
import {
  auditFailedLogin,
  exchangeIdentity,
  googleClient,
  login,
  LoginError,
} from '../services/auth';
import { passwordLogin } from '../services/password-login';
import { revokePush } from '../services/push';

const STATE_COOKIE = 'prismage_oauth_state';
const VERIFIER_COOKIE = 'prismage_oauth_verifier';
const RETURN_COOKIE = 'prismage_oauth_return';
// Canonical lowercase UUID only: the push notification click target built by the web app.
const NOTIFICATION_RETURN =
  /^\/\?notification=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function safeReturn(value: string | undefined) {
  if (!value || value.length > 1000 || /[\r\n\\]/.test(value)) return '/';
  if (/^\/cli\/activate(?:\?|$)/.test(value)) return value;
  return NOTIFICATION_RETURN.test(value) && idSchema.safeParse(value.slice(15)).success
    ? value
    : '/';
}
export function registerAuthRoutes(app: Hono<AppEnv>) {
  app.use('/api/auth/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.get('/api/auth/google', (c) => {
    setCookie(c, RETURN_COOKIE, safeReturn(c.req.query('next')), cookieOptions(600));
    const state = generateState();
    const verifier = generateCodeVerifier();
    const url = googleClient().createAuthorizationURL(state, verifier, [
      'openid',
      'email',
      'profile',
    ]);
    setCookie(c, STATE_COOKIE, state, cookieOptions(600));
    setCookie(c, VERIFIER_COOKIE, verifier, cookieOptions(600));
    return c.redirect(url.toString());
  });
  app.get('/api/auth/google/callback', async (c) => {
    const returnTo = safeReturn(getCookie(c, RETURN_COOKIE));
    if (getCookie(c, RETURN_COOKIE) !== undefined) clearCookie(c, RETURN_COOKIE);
    const expectedState = getCookie(c, STATE_COOKIE);
    const verifier = getCookie(c, VERIFIER_COOKIE);
    clearCookie(c, STATE_COOKIE);
    clearCookie(c, VERIFIER_COOKIE);
    // Anonymous callbacks (bad state, provider errors) must not write rows: audit only once Google
    // vouched for an identity.
    let identified = false;
    try {
      const states = c.req.queries('state') ?? [];
      const codes = c.req.queries('code') ?? [];
      if (
        states.length !== 1 ||
        codes.length !== 1 ||
        !states[0] ||
        !codes[0] ||
        !expectedState ||
        states[0] !== expectedState ||
        !verifier
      )
        throw new LoginError('invalid_callback');
      if (c.req.query('error') !== undefined) throw new LoginError('provider_error');
      const identity = await exchangeIdentity(codes[0], verifier);
      identified = true;
      const token = await login(identity);
      setCookie(c, SESSION_COOKIE, token, cookieOptions(SESSION_SECONDS));
      return c.redirect(returnTo);
    } catch (error) {
      if (!(error instanceof LoginError)) throw error;
      if (identified) await auditFailedLogin();
      return c.redirect(
        `/login?error=${error.code}${returnTo === '/' ? '' : `&next=${encodeURIComponent(returnTo)}`}`,
      );
    }
  });
  app.get('/api/auth/config', (c) =>
    c.json({ passwordLogin: getBaseEnv().PASSWORD_LOGIN_ENABLED }),
  );
  // shortcut: temporary password login, remove when SSO is the only login
  app.post('/api/auth/password', async (c) => {
    if (!getBaseEnv().PASSWORD_LOGIN_ENABLED) throw new ApiError(404, 'NOT_FOUND');
    const { email, password } = await body(c, passwordLoginSchema);
    // The last hop is the one our own proxy appended (nginx `$proxy_add_x_forwarded_for`; Vercel
    // overwrites the header with a single address). Earlier hops are client-chosen: never trust them.
    const ip = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';
    const token = await passwordLogin(email, password, ip);
    setCookie(c, SESSION_COOKIE, token, cookieOptions(SESSION_SECONDS));
    return c.body(null, 204);
  });
  app.get('/api/auth/me', requireSession, (c) => c.json(c.get('user')));
  app.post('/api/auth/logout', cookieOnly, async (c) => {
    await getDb().transaction(async (tx) => {
      await revokePush(tx, c.get('user').id, c.get('sessionId'));
      await tx.delete(sessions).where(eq(sessions.id, c.get('sessionId')));
      await audit(tx, {
        actorId: c.get('user').id,
        action: 'auth.logout',
        resourceType: 'user',
        resourceId: c.get('user').id,
        meta: {},
      });
    });
    clearCookie(c, SESSION_COOKIE);
    return c.body(null, 204);
  });
}
