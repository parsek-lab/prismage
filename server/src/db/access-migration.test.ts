import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

it(
  'preserves users, memberships, timestamps and audit history while removing roles and manage',
  () =>
    withMigrationSchema('access_migration', async ({ sql, files: migrations, apply }) => {
      for (const file of migrations.filter((name) => Number(name.slice(0, 4)) < 12))
        await apply(file);
      const ids = Array.from({ length: 6 }, () => randomUUID());
      const levels = ['manage', 'write', 'read', 'manage', 'write', 'read'];
      const roles = ['admin', 'member', 'guest', 'admin', 'member', 'guest'];
      const project = randomUUID();
      await sql`insert into projects (id, name) values (${project}, 'Existing')`;
      for (const [i, id] of ids.entries()) {
        await sql`insert into users (id, email, role, status) values (${id}, ${`${id}@migration.invalid`}, ${roles[i]!}, ${i < 3 ? 'active' : 'disabled'})`;
        await sql`insert into project_members (project_id, user_id, level) values (${project}, ${id}, ${levels[i]!})`;
      }
      await sql`insert into audit_log (action, resource_type, meta) values ('user.role_change', 'user', ${sql.json({ fields: ['role'] })}), ('group.members', 'group', ${sql.json({ ids })})`;
      const beforeUsers = await sql`select * from users order by id`;
      const beforeMembers = await sql`select * from project_members order by user_id`;
      const history = await sql`select * from audit_log order by id`;
      const file = migrations.find((name) => name.startsWith('0012_'));
      if (!file) throw new Error('Missing access migration');
      await apply(file);
      const afterUsers = await sql`select * from users order by id`;
      expect(afterUsers).toEqual(
        beforeUsers.map(({ role, ...user }) => ({ ...user, is_admin: role === 'admin' })),
      );
      expect(await sql`select * from project_members order by user_id`).toEqual(
        beforeMembers.map((member) => ({
          ...member,
          level: member.level === 'manage' ? 'write' : member.level,
        })),
      );
      expect(await sql`select * from audit_log order by id`).toEqual(history);
      const labels =
        await sql`select enumlabel from pg_enum where enumtypid = 'project_member_level'::regtype order by enumsortorder`;
      expect(labels.map((row) => row.enumlabel)).toEqual(['read', 'write']);
      const [removed] = await sql`select to_regtype('user_role') as role`;
      expect(removed!.role).toBeNull();
      const [normal] =
        await sql`insert into users (email, status) values ('default@migration.invalid', 'active') returning is_admin`;
      expect(normal!.is_admin).toBe(false);
    }),
  30_000,
);
