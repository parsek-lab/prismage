import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { auditEventSchema } from 'shared';
import { withMigrationSchema } from '../test/db';

it(
  'migrates old team and share access without losing stronger grants or audit history',
  () =>
    withMigrationSchema(
      'members_migration',
      async ({ sql, namespace, files: migrations, apply }) => {
        for (const migration of migrations.filter((name) => Number(name.slice(0, 4)) <= 9))
          await apply(migration);
        const ids = Array.from({ length: 10 }, () => randomUUID());
        const [admin, manager, guest, direct, grouped, disabled, team, extra, project, item] =
          ids as [string, string, string, string, string, string, string, string, string, string];
        for (const [id, role, status] of [
          [admin, 'admin', 'active'],
          [manager, 'member', 'active'],
          [guest, 'guest', 'active'],
          [direct, 'member', 'active'],
          [grouped, 'member', 'active'],
          [disabled, 'member', 'disabled'],
        ]) {
          await sql`insert into users (id, email, role, status) values (${id!}, ${`${id}@migration.invalid`}, ${role!}, ${status!})`;
        }
        await sql`insert into groups (id, name) values (${team}, 'Delivery'), (${extra}, 'Shared')`;
        for (const user of [admin, manager, guest, disabled])
          await sql`insert into group_members (group_id, user_id) values (${team}, ${user})`;
        for (const user of [manager, guest, grouped])
          await sql`insert into group_members (group_id, user_id) values (${extra}, ${user})`;
        await sql`insert into projects (id, name, team_group_id) values (${project}, 'Existing project', ${team})`;
        await sql`insert into notes (id, project_id, body, visibility, created_by) values (${item}, ${project}, 'Private content', 'private', ${manager})`;
        const share = async (
          type: string,
          resource: string,
          granteeType: string,
          granteeId: string,
          permission: string,
        ) =>
          sql`insert into shares (resource_type, resource_id, grantee_type, grantee_id, permission, created_by) values (${type}, ${resource}, ${granteeType}, ${granteeId}, ${permission}, ${admin})`;
        await share('project', project, 'user', direct, 'read');
        await share('project', project, 'user', manager, 'read');
        await share('project', project, 'user', guest, 'read');
        await share('project', project, 'user', grouped, 'read');
        await share('project', project, 'group', extra, 'write');
        await share('project', project, 'group', team, 'read');
        await share('note', item, 'user', guest, 'read');
        await share('note', item, 'user', manager, 'write');
        await share('note', item, 'group', team, 'read');
        await share('note', item, 'group', extra, 'write');
        await sql`insert into audit_log (actor_id, action, resource_type, resource_id, meta) values (${admin}, 'group.members', 'group', ${team}, ${sql.json({ ids: [manager] })})`;
        const [history] = await sql`select * from audit_log`;
        const next = migrations.find((name) => name.startsWith('0010_'));
        if (!next) throw new Error('Missing project members migration');
        for (const migration of migrations.filter(
          (name) => Number(name.slice(0, 4)) >= 10 && Number(name.slice(0, 4)) <= 11,
        ))
          await apply(migration);
        const constraints =
          await sql`select conname from pg_constraint where conrelid = 'project_members'::regclass`;
        expect(constraints.map((row) => row.conname)).toEqual(
          expect.arrayContaining([
            'project_members_project_id_projects_id_fk',
            'project_members_user_id_users_id_fk',
          ]),
        );
        const members =
          await sql`select user_id, level from project_members where project_id = ${project}`;
        expect(Object.fromEntries(members.map((row) => [row.user_id, row.level]))).toEqual({
          [admin]: 'manage',
          [manager]: 'manage',
          [guest]: 'write',
          [direct]: 'read',
          [grouped]: 'write',
          [disabled]: 'manage',
        });
        const grants =
          await sql`select grantee_id, permission from shares where resource_type = 'note' and resource_id = ${item}`;
        expect(Object.fromEntries(grants.map((row) => [row.grantee_id, row.permission]))).toEqual({
          [admin]: 'read',
          [manager]: 'write',
          [guest]: 'write',
          [grouped]: 'write',
          [disabled]: 'read',
        });
        expect(await sql`select * from shares where resource_type = 'project'`).toHaveLength(0);
        const [after] = await sql`select * from audit_log`;
        expect(after).toEqual(history);
        expect(
          auditEventSchema.safeParse({
            id: after!.id,
            actorId: after!.actor_id,
            action: after!.action,
            resourceType: after!.resource_type,
            resourceId: after!.resource_id,
            meta: after!.meta,
            createdAt: after!.created_at.toISOString(),
          }).success,
        ).toBe(true);
        await sql`insert into audit_log (action, resource_type) values ('project.members', 'project')`;
        const [removed] =
          await sql`select to_regclass('groups') as groups, to_regclass('group_members') as members`;
        expect(removed).toEqual({ groups: null, members: null });
        const columns =
          await sql`select column_name from information_schema.columns where table_schema = ${namespace} and table_name in ('projects', 'shares')`;
        expect(columns.map((row) => row.column_name)).not.toContain('team_group_id');
        expect(columns.map((row) => row.column_name)).not.toContain('grantee_type');
        await expect(
          sql`insert into shares (resource_type, resource_id, grantee_id, permission, created_by) values ('project', ${project}, ${direct}, 'read', ${admin})`,
        ).rejects.toThrow();
        await sql`delete from projects where id = ${project}`;
        expect(await sql`select * from project_members`).toHaveLength(0);
      },
    ),
  30_000,
);
