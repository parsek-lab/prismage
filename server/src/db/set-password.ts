import { and, eq } from 'drizzle-orm';
import { audit } from '../lib/audit';
import { hashPassword } from '../lib/password';
import { revokeUserTokens } from '../services/tokens';
import { revokePush } from '../services/push';
import { getDb, getSql } from './client';
import { sessions, users } from './schema';

// shortcut: temporary password login, remove when SSO is the only login
// Usage: PRISMAGE_NEW_PASSWORD=... npm run user:set-password -- <email>
// The password comes from the environment only, never from argv, and is never printed.
const email = process.argv[2]?.trim().toLowerCase();
const password = process.env.PRISMAGE_NEW_PASSWORD;
try {
  if (!email) throw new Error('Usage: npm run user:set-password -- <email>');
  if (!password || password.length < 8 || password.length > 256)
    throw new Error('PRISMAGE_NEW_PASSWORD must be set (8-256 characters)');
  const passwordHash = await hashPassword(password);
  await getDb().transaction(async (tx) => {
    const [user] = await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(and(eq(users.email, email), eq(users.identityKind, 'person')))
      .returning({ id: users.id });
    // Service identities never get a password; the database rejects it as well.
    if (!user) throw new Error('No person account with this email');
    // Same cleanup as an admin password change; no actor: the script is run from the shell.
    await revokePush(tx, user.id);
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await revokeUserTokens(tx, null, user.id);
    await audit(tx, {
      actorId: null,
      action: 'user.update',
      resourceType: 'user',
      resourceId: user.id,
      meta: { fields: ['password'] },
    });
  });
  console.log('Password set.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Failed');
  process.exitCode = 1;
} finally {
  await getSql().end();
}
