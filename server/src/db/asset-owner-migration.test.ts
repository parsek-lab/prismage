import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type postgres from 'postgres';
import { expect, it } from 'vitest';
import { withMigrationSchema } from '../test/db';

// Contract: docs/specs/asset-ownership-engineering-contract.md, M1 / R1 (section 2.1), renumbered
// by docs/specs/asset-migration-order.md. Migration 0041 follows the blocked-status 0040 and is
// additive and inert: it adds nullable ownership columns, their named restrictions, one index and
// one check, and changes nothing for rows written by code that does not know about them.
// Enforcement (NOT NULL, partial unique index, triggers) belongs to 0042 and must not appear here.

const TARGET = '0041_purple_robbie_robertson.sql';
const folder = new URL('../../../drizzle/', import.meta.url);

const OWNER_FK = 'assets_project_id_projects_id_fk';
const INHERITED_FK = 'project_assets_inherited_creator_id_users_id_fk';
const INHERITED_CHECK = 'project_assets_inherited_creator_project_only';
const OWNER_INDEX = 'assets_project_idx';

type MigrationSchema = {
  sql: postgres.Sql;
  namespace: string;
  files: string[];
  apply: (file: string) => Promise<void>;
};

type Fixture = {
  user: string;
  otherUser: string;
  home: string;
  other: string;
  task: string;
  projectLink: string;
  taskLink: string;
  fileAsset: string;
  pendingAsset: string;
  dualTaskLink: string;
};

/** Applies every migration before 0041 (blocked 0040 included), then seeds pre-0041 rows. */
async function legacySchema(
  test: (schema: MigrationSchema, fixture: Fixture, target: string) => Promise<void>,
) {
  await withMigrationSchema('asset_owner', async (schema) => {
    const target = schema.files.find((name) => name === TARGET);
    if (!target) throw new Error('Missing asset ownership migration');
    // The throwaway schema needs no crash durability. Not waiting for a WAL flush per DDL commit
    // keeps the same statements, order, per-statement commits and errors on this one connection.
    await schema.sql`set synchronous_commit = off`;
    for (const file of schema.files.filter((name) => name < target)) await schema.apply(file);
    await test(schema, await seedLegacy(schema.sql), target);
  });
}

async function seedLegacy(sql: postgres.Sql): Promise<Fixture> {
  const user = randomUUID();
  const otherUser = randomUUID();
  const home = randomUUID();
  const other = randomUUID();
  const task = randomUUID();
  const blockedTask = randomUUID();
  const createdAt = '2026-01-01T00:00:00Z';
  await sql`insert into users (id, email, status) values
    (${user}, ${`${user}@migration.invalid`}, 'active'),
    (${otherUser}, ${`${otherUser}@migration.invalid`}, 'active')`;
  await sql`insert into projects (id, name) values (${home}, 'Home'), (${other}, 'Other')`;
  await sql`insert into tasks (id, project_id, title, created_by) values
    (${task}, ${home}, 'Historic task', ${user})`;
  // 0040 is already committed, so the new label is usable (the real migrator commits it first).
  await sql`insert into tasks (id, project_id, title, status, created_by) values
    (${blockedTask}, ${home}, 'Blocked task', 'blocked', ${user})`;

  const fileAsset = randomUUID();
  const pendingAsset = randomUUID();
  const dualAsset = randomUUID();
  const crossAsset = randomUUID();
  await sql`insert into assets
      (id, kind, status, name, blob_pathname, url, content_type, size_bytes, uploaded_by, created_at)
    values
      (${fileAsset}, 'file', 'ready', 'Report', ${`assets/${fileAsset}/report.pdf`}, null,
        'application/pdf', 2048, ${user}, ${createdAt}),
      (${pendingAsset}, 'file', 'pending', 'Draft', ${`assets/${pendingAsset}/draft.pdf`}, null,
        'application/pdf', 512, ${user}, ${createdAt}),
      (${dualAsset}, 'link', 'ready', 'Dual', null, 'https://example.com/dual', null, null,
        ${otherUser}, ${createdAt}),
      (${crossAsset}, 'link', 'ready', 'Cross', null, 'https://example.com/cross', null, null,
        ${user}, ${createdAt})`;

  const projectLink = randomUUID();
  const taskLink = randomUUID();
  const dualLink = randomUUID();
  const dualTaskLink = randomUUID();
  const crossLink = randomUUID();
  const crossOtherLink = randomUUID();
  await sql`insert into project_assets
      (id, project_id, task_id, asset_id, tags, team_override, created_by, created_at)
    values
      (${projectLink}, ${home}, null, ${fileAsset}, '{ops}', false, ${user}, ${createdAt}),
      (${taskLink}, null, ${task}, ${fileAsset}, '{}', true, ${otherUser}, ${createdAt}),
      (${dualLink}, ${home}, null, ${dualAsset}, '{}', false, ${user}, ${createdAt}),
      (${dualTaskLink}, null, ${task}, ${dualAsset}, '{}', false, ${otherUser}, ${createdAt}),
      (${crossLink}, ${home}, null, ${crossAsset}, '{a}', false, ${user}, ${createdAt}),
      (${crossOtherLink}, ${other}, null, ${crossAsset}, '{b}', false, ${otherUser}, ${createdAt})`;
  for (const link of [projectLink, taskLink, dualLink, dualTaskLink, crossLink, crossOtherLink])
    await sql`insert into audit_log
        (actor_id, action, resource_type, resource_id, meta, created_at)
      values (${user}, 'asset.link', 'asset_link', ${link}, ${sql.json({ ids: [] })}, ${createdAt})`;
  // A project cover keeps its link referenced, as a historic instance can.
  await sql`update projects set cover_link_id = ${projectLink} where id = ${home}`;

  return {
    user,
    otherUser,
    home,
    other,
    task,
    projectLink,
    taskLink,
    fileAsset,
    pendingAsset,
    dualTaskLink,
  };
}

/** Every pre-0041 column of every relevant table, so "unchanged" is exact. */
async function snapshot(sql: postgres.Sql) {
  return {
    assets: await sql`select id, kind, status, name, blob_pathname, url, content_type, size_bytes,
        uploaded_by, created_at from assets order by id`,
    links: await sql`select id, project_id, task_id, asset_id, tags, team_override, created_by,
        created_at from project_assets order by id`,
    tasks: await sql`select id, project_id, title, status, parent_id, created_by, created_at,
        updated_at from tasks order by id`,
    projects: await sql`select id, name, status, parent_id, cover_link_id, created_at, updated_at
        from projects order by id`,
    audit: await sql`select id, actor_id, action, resource_type, resource_id, meta, created_at
        from audit_log order by id`,
  };
}

/** Runs a statement in its own transaction and returns the error instead of failing the test. */
async function failure(
  sql: postgres.Sql,
  statement: (tx: postgres.TransactionSql<Record<string, never>>) => Promise<unknown>,
) {
  const error = await sql.begin(statement).then(
    () => null,
    (thrown: unknown) => thrown,
  );
  return error as { code?: string; constraint_name?: string } | null;
}

it('adds nullable ownership columns and leaves historic rows, links and bytes untouched', () =>
  legacySchema(async (schema, _fixture, target) => {
    const { sql } = schema;
    const before = await snapshot(sql);
    await schema.apply(target);
    expect(await snapshot(sql)).toEqual(before);
    expect(
      await sql`select count(*)::int as count from assets where project_id is not null`,
    ).toEqual([{ count: 0 }]);
    expect(
      await sql`select count(*)::int as count from project_assets
        where inherited_creator_id is not null`,
    ).toEqual([{ count: 0 }]);
  }));

it('declares the ownership columns, index and named constraints from the contract', () =>
  legacySchema(async (schema, _fixture, target) => {
    const { sql, namespace } = schema;
    await schema.apply(target);
    const columns = await sql`select table_name, column_name, is_nullable, data_type,
        column_default
      from information_schema.columns
      where table_schema = ${namespace}
        and ((table_name = 'assets' and column_name = 'project_id')
          or (table_name = 'project_assets' and column_name = 'inherited_creator_id'))
      order by table_name`;
    expect(columns).toEqual([
      {
        table_name: 'assets',
        column_name: 'project_id',
        is_nullable: 'YES',
        data_type: 'uuid',
        column_default: null,
      },
      {
        table_name: 'project_assets',
        column_name: 'inherited_creator_id',
        is_nullable: 'YES',
        data_type: 'uuid',
        column_default: null,
      },
    ]);
    const [index] = await sql`select indexdef from pg_indexes
      where schemaname = ${namespace} and indexname = ${OWNER_INDEX}`;
    if (!index) throw new Error('Missing assets_project_idx');
    expect(index.indexdef).toMatch(/USING btree \(project_id\)$/);
    expect(index.indexdef).not.toContain('UNIQUE');

    const constraints = await sql`select conname, contype, confdeltype, convalidated,
        pg_get_constraintdef(oid) as definition
      from pg_constraint
      where connamespace = ${namespace}::regnamespace
        and conname in (${OWNER_FK}, ${INHERITED_FK}, ${INHERITED_CHECK})`;
    expect(Object.fromEntries(constraints.map((row) => [row.conname, row.contype]))).toEqual({
      [OWNER_FK]: 'f',
      [INHERITED_FK]: 'f',
      [INHERITED_CHECK]: 'c',
    });
    for (const name of [OWNER_FK, INHERITED_FK]) {
      const row = constraints.find((entry) => entry.conname === name)!;
      expect(row.confdeltype).toBe('r');
      expect(row.convalidated).toBe(true);
    }
    const owner = constraints.find((entry) => entry.conname === OWNER_FK)!;
    expect(String(owner.definition)).toContain('REFERENCES projects(id) ON DELETE RESTRICT');
    expect(String(owner.definition)).toContain('FOREIGN KEY (project_id)');
    const inherited = constraints.find((entry) => entry.conname === INHERITED_FK)!;
    expect(String(inherited.definition)).toContain('REFERENCES users(id) ON DELETE RESTRICT');
    expect(String(inherited.definition)).toContain('FOREIGN KEY (inherited_creator_id)');
    const check = constraints.find((entry) => entry.conname === INHERITED_CHECK)!;
    expect(String(check.definition)).toMatch(/inherited_creator_id IS NULL/i);
    expect(String(check.definition)).toMatch(/task_id IS NULL/i);

    // M4 artefacts must not be present yet.
    expect(
      await sql`select conname from pg_constraint
        where connamespace = ${namespace}::regnamespace and conname = 'assets_owner_required'`,
    ).toEqual([]);
    expect(
      await sql`select indexname from pg_indexes
        where schemaname = ${namespace} and indexname = 'project_assets_one_task_per_asset'`,
    ).toEqual([]);
    expect(
      await sql`select proname from pg_proc
        where pronamespace = ${namespace}::regnamespace
          and proname in ('asset_owner_check', 'project_assets_integrity',
            'assets_owner_integrity', 'tasks_asset_owner_integrity')`,
    ).toEqual([]);
    expect(
      await sql`select tgname from pg_trigger
        where not tgisinternal and tgrelid in ('assets'::regclass, 'project_assets'::regclass,
          'tasks'::regclass)
          and tgname in ('project_assets_integrity', 'assets_owner_integrity',
            'tasks_asset_owner_integrity')`,
    ).toEqual([]);
  }));

it('accepts a valid project-only inherited creator and rejects a task-owned one', () =>
  legacySchema(async (schema, fixture, target) => {
    const { sql } = schema;
    await schema.apply(target);
    const asset = randomUUID();
    const otherAsset = randomUUID();
    await sql`insert into assets (id, kind, status, name, url, uploaded_by)
      values (${asset}, 'link', 'ready', 'Detachable', 'https://example.com/detachable', ${fixture.user}),
        (${otherAsset}, 'link', 'ready', 'Detachable2', 'https://example.com/detachable-2', ${fixture.user})`;

    // Detached project link (what later detach code writes): accepted.
    const detached = randomUUID();
    await sql`insert into project_assets
        (id, project_id, task_id, asset_id, inherited_creator_id, created_by)
      values (${detached}, ${fixture.home}, null, ${asset}, ${fixture.user}, ${fixture.user})`;
    expect(
      await sql`select inherited_creator_id from project_assets where id = ${detached}`,
    ).toEqual([{ inherited_creator_id: fixture.user }]);

    // Task link with an inherited creator: rejected by the named check. The attempted write runs
    // in its own transaction, so the expected failure cannot poison this connection's state.
    expect(
      await failure(
        sql,
        (tx) => tx`insert into project_assets
            (project_id, task_id, asset_id, inherited_creator_id, created_by)
          values (null, ${fixture.task}, ${asset}, ${fixture.user}, ${fixture.user})`,
      ),
    ).toMatchObject({ code: '23514', constraint_name: INHERITED_CHECK });
    // The connection still accepts the valid project-only shape afterwards.
    const accepted = randomUUID();
    await sql`insert into project_assets (id, project_id, asset_id, inherited_creator_id, created_by)
      values (${accepted}, ${fixture.home}, ${otherAsset}, ${fixture.otherUser}, ${fixture.user})`;
    expect(
      await sql`select inherited_creator_id from project_assets where id = ${accepted}`,
    ).toEqual([{ inherited_creator_id: fixture.otherUser }]);
    // An existing task link cannot gain a creator exception either.
    expect(
      await failure(
        sql,
        (tx) => tx`update project_assets set inherited_creator_id = ${fixture.user}
          where id = ${fixture.taskLink}`,
      ),
    ).toMatchObject({ code: '23514', constraint_name: INHERITED_CHECK });
  }));

it('rejects dangling references and owner deletion with the named restrict foreign keys', () =>
  legacySchema(async (schema, fixture, target) => {
    const { sql } = schema;
    const [server] = await sql<{ version: number }[]>`
      select current_setting('server_version_num')::int as version`;
    if (!server) throw new Error('Missing PostgreSQL server version');
    // PostgreSQL 18 changed RESTRICT violations, not dangling-reference violations.
    const restrictCode = server.version >= 180000 ? '23001' : '23503';
    await schema.apply(target);
    const ownedAsset = randomUUID();
    const ownedBlob = `assets/${ownedAsset}/owned.pdf`;
    await sql`insert into assets
        (id, kind, status, name, blob_pathname, content_type, size_bytes, uploaded_by, project_id)
      values (${ownedAsset}, 'file', 'ready', 'Owned', ${ownedBlob}, 'application/pdf', 1024,
        ${fixture.user}, ${fixture.home})`;
    const creatorAsset = randomUUID();
    await sql`insert into assets (id, kind, status, name, url, uploaded_by)
      values (${creatorAsset}, 'link', 'ready', 'Creator', 'https://example.com/creator',
        ${fixture.user})`;

    // Dangling owners are refused by the named owner foreign key.
    const danglingOwner = await failure(
      sql,
      (tx) => tx`update assets set project_id = ${randomUUID()} where id = ${fixture.fileAsset}`,
    );
    expect(danglingOwner).toMatchObject({ code: '23503', constraint_name: OWNER_FK });
    expect(
      await failure(
        sql,
        (tx) => tx`insert into assets (kind, status, name, url, uploaded_by, project_id)
          values ('link', 'ready', 'Dangling', 'https://example.com/x', ${fixture.user},
            ${randomUUID()})`,
      ),
    ).toMatchObject({ code: '23503', constraint_name: OWNER_FK });
    const danglingCreator = await failure(
      sql,
      (tx) => tx`insert into project_assets
          (project_id, asset_id, inherited_creator_id, created_by)
        values (${fixture.home}, ${creatorAsset}, ${randomUUID()}, ${fixture.user})`,
    );
    expect(danglingCreator).toMatchObject({ code: '23503', constraint_name: INHERITED_FK });

    // A referenced owning project cannot be deleted, and nothing cascades away.
    const before = await snapshot(sql);
    expect(
      await failure(sql, (tx) => tx`delete from projects where id = ${fixture.home}`),
    ).toMatchObject({ code: restrictCode, constraint_name: OWNER_FK });
    expect(await snapshot(sql)).toEqual(before);
    expect(await sql`select blob_pathname from assets where id = ${ownedAsset}`).toEqual([
      { blob_pathname: ownedBlob },
    ]);
    expect(await sql`select id from projects where id = ${fixture.home}`).toEqual([
      { id: fixture.home },
    ]);

    // A referenced inherited creator cannot be deleted either.
    const creator = randomUUID();
    await sql`insert into users (id, email, status) values
      (${creator}, ${`${creator}@migration.invalid`}, 'active')`;
    const detached = randomUUID();
    await sql`insert into project_assets
        (id, project_id, asset_id, inherited_creator_id, created_by)
      values (${detached}, ${fixture.other}, ${ownedAsset}, ${creator}, ${fixture.user})`;
    expect(await failure(sql, (tx) => tx`delete from users where id = ${creator}`)).toMatchObject({
      code: restrictCode,
      constraint_name: INHERITED_FK,
    });
    expect(
      await sql`select inherited_creator_id from project_assets where id = ${detached}`,
    ).toEqual([{ inherited_creator_id: creator }]);
    expect(await sql`select id from users where id = ${creator}`).toEqual([{ id: creator }]);
  }));

it('keeps the pre-0041 writers working while every owner stays null', () =>
  legacySchema(async (schema, fixture, target) => {
    const { sql } = schema;
    await schema.apply(target);
    // Registration and completion of an upload by the current code: a null-owner row, then a
    // null-owner project link. Baseline behaviour of this inert candidate, not the future
    // owner-aware semantics.
    const uploaded = randomUUID();
    await sql`insert into assets (id, kind, status, name, blob_pathname, content_type, size_bytes,
        uploaded_by)
      values (${uploaded}, 'file', 'pending', 'Upload', ${`assets/${uploaded}/upload.pdf`},
        'application/pdf', 256, ${fixture.user})`;
    expect(await sql`select project_id, status from assets where id = ${uploaded}`).toEqual([
      { project_id: null, status: 'pending' },
    ]);
    const uploadLink = randomUUID();
    await sql`update assets set status = 'ready' where id = ${uploaded}`;
    await sql`insert into project_assets (id, project_id, asset_id, created_by)
      values (${uploadLink}, ${fixture.home}, ${uploaded}, ${fixture.user})`;

    // moveProjectAsset (project link only) and moveTask (task and links) still run.
    await sql`update project_assets set project_id = ${fixture.other} where id = ${fixture.projectLink}`;
    await sql`update tasks set project_id = ${fixture.other} where id = ${fixture.task}`;

    // unlinkAsset: the task link and a project link disappear, the assets stay.
    await sql`delete from project_assets where id = ${fixture.taskLink}`;
    await sql`delete from project_assets where id = ${fixture.dualTaskLink}`;
    expect(
      await sql`select count(*)::int as count from assets
        where id in (${fixture.fileAsset}, ${uploaded})`,
    ).toEqual([{ count: 2 }]);

    // Legacy project deletion: no owner is recorded, so the restrict foreign key never fires.
    // Project links cascade, task links of the deleted task cascade, asset rows survive.
    await sql`delete from projects where id = ${fixture.home}`;
    expect(await sql`select id from projects where id = ${fixture.home}`).toEqual([]);
    // The task moved to the other project before the deletion, so it survives.
    expect(await sql`select project_id from tasks where id = ${fixture.task}`).toEqual([
      { project_id: fixture.other },
    ]);
    expect(
      await sql`select id from assets
        where id in (${fixture.fileAsset}, ${fixture.pendingAsset}, ${uploaded}) order by id`,
    ).toHaveLength(3);
    expect(await sql`select blob_pathname from assets where id = ${fixture.pendingAsset}`).toEqual([
      { blob_pathname: `assets/${fixture.pendingAsset}/draft.pdf` },
    ]);

    // Nothing in this candidate records an owner.
    expect(
      await sql`select count(*)::int as count from assets where project_id is not null`,
    ).toEqual([{ count: 0 }]);
    expect(
      await sql`select count(*)::int as count from project_assets
        where inherited_creator_id is not null`,
    ).toEqual([{ count: 0 }]);
  }));

it('is the third link of the 0039 → 0040 → 0041 chain, with a fresh timestamp and a five-value snapshot', async () => {
  const journal = JSON.parse(await readFile(new URL('meta/_journal.json', folder), 'utf8')) as {
    entries: { idx: number; when: number; tag: string }[];
  };
  for (let i = 1; i < journal.entries.length; i++) {
    expect(journal.entries[i]!.idx).toBe(journal.entries[i - 1]!.idx + 1);
    expect(journal.entries[i]!.when).toBeGreaterThan(journal.entries[i - 1]!.when);
  }
  const entry = (tag: string) => journal.entries.find((candidate) => candidate.tag === tag)!;
  const service = entry('0039_service_identities');
  const blocked = entry('0040_flashy_sharon_carter');
  const assets = entry(TARGET.replace('.sql', ''));
  expect([service.idx, blocked.idx, assets.idx]).toEqual([39, 40, 41]);
  expect(assets.when).toBeGreaterThan(blocked.when);
  // The historical accepted foundation carried its own 0040 with this older timestamp. The drizzle
  // migrator skips any entry not newer than the last applied one, so it would never have run.
  const HISTORICAL_FOUNDATION_WHEN = 1794746510651;
  expect(assets.when).toBeGreaterThan(HISTORICAL_FOUNDATION_WHEN);
  expect(blocked.when).toBeGreaterThan(HISTORICAL_FOUNDATION_WHEN);
  // Migrator rule (drizzle-orm `migrate`): only entries newer than the latest applied are pending.
  expect(journal.entries.filter((candidate) => candidate.when > blocked.when)).toEqual([assets]);

  const read = async (name: string) =>
    JSON.parse(await readFile(new URL(`meta/${name}_snapshot.json`, folder), 'utf8'));
  const [s39, s40, s41] = [await read('0039'), await read('0040'), await read('0041')];
  expect(s40.prevId).toBe(s39.id);
  expect(s41.prevId).toBe(s40.id);
  expect(s41.id).not.toBe(s40.id);
  expect(s41.enums['public.task_status'].values).toEqual([
    'todo',
    'doing',
    'blocked',
    'done',
    'archived',
  ]);
  // Only the six intended additions differ from the blocked snapshot.
  const expected = structuredClone(s40);
  expected.tables['public.assets'].columns.project_id =
    s41.tables['public.assets'].columns.project_id;
  expected.tables['public.assets'].foreignKeys.assets_project_id_projects_id_fk =
    s41.tables['public.assets'].foreignKeys.assets_project_id_projects_id_fk;
  expected.tables['public.assets'].indexes.assets_project_idx =
    s41.tables['public.assets'].indexes.assets_project_idx;
  const links = expected.tables['public.project_assets'];
  const linksNext = s41.tables['public.project_assets'];
  links.columns.inherited_creator_id = linksNext.columns.inherited_creator_id;
  links.foreignKeys.project_assets_inherited_creator_id_users_id_fk =
    linksNext.foreignKeys.project_assets_inherited_creator_id_users_id_fk;
  links.checkConstraints.project_assets_inherited_creator_project_only =
    linksNext.checkConstraints.project_assets_inherited_creator_project_only;
  expect({ ...s41, id: s40.id, prevId: s40.prevId }).toEqual(expected);
  expect(s41.tables['public.assets'].columns.project_id).toMatchObject({
    type: 'uuid',
    notNull: false,
  });
  expect(s41.tables['public.assets'].columns.project_id.default).toBeUndefined();
  expect(linksNext.columns.inherited_creator_id).toMatchObject({ type: 'uuid', notNull: false });
  expect(linksNext.columns.inherited_creator_id.default).toBeUndefined();
});

it('generates exactly the six additive statements and never touches the task_status enum', async () => {
  const source = await readFile(new URL(TARGET, folder), 'utf8');
  const statements = source
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean);
  expect(statements).toEqual([
    'ALTER TABLE "assets" ADD COLUMN "project_id" uuid;',
    'ALTER TABLE "project_assets" ADD COLUMN "inherited_creator_id" uuid;',
    'ALTER TABLE "assets" ADD CONSTRAINT "assets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;',
    'ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_id_users_id_fk" FOREIGN KEY ("inherited_creator_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;',
    'CREATE INDEX "assets_project_idx" ON "assets" USING btree ("project_id");',
    'ALTER TABLE "project_assets" ADD CONSTRAINT "project_assets_inherited_creator_project_only" CHECK ("project_assets"."inherited_creator_id" is null or "project_assets"."task_id" is null);',
  ]);
  // The real migrator runs every pending file in one transaction: the label added by 0040 must not
  // be used before that transaction commits.
  expect(source).not.toMatch(/blocked|task_status/i);
});

it('replays 0040 then 0041 over blocked rows, keeping every old row and the new label usable', () =>
  legacySchema(async (schema, fixture, target) => {
    const { sql } = schema;
    const before = await snapshot(sql);
    expect(before.tasks.map((task) => task.status)).toContain('blocked');
    await schema.apply(target);
    expect(await snapshot(sql)).toEqual(before);
    await sql`insert into tasks (project_id, title, status, created_by)
      values (${fixture.home}, 'After 0041', 'blocked', ${fixture.user})`;
    expect(await sql`select count(*)::int as count from tasks where status = 'blocked'`).toEqual([
      { count: 2 },
    ]);
  }));
