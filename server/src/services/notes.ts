import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { noteFilterOptionsSchema, noteSchema, type ItemTeamsInput, type Me } from 'shared';
import {
  deleteItemTeamsFor,
  itemFilter,
  projectScopeFilter,
  requireItem,
  requireMove,
  requireProject,
  writableItemIds,
} from '../authz';
import { getDb, one } from '../db/client';
import { notes, tasks, users } from '../db/schema';
import { audit, type Db, type Tx } from '../lib/audit';
import { ApiError } from '../lib/errors';
import { likePattern } from '../lib/validation';
import {
  applyMentions,
  notifyTaskNoteAdded,
  retargetNotifications,
  taskNoteSubscriberIds,
} from './notifications';
import { lockTaskStatus, rejectArchived } from './task-archive';
import { projectNames } from './projects';
import { creationDefaults, lockProject, projectTeamsFor } from './task-access';
import { itemTeamGrants, replaceItemTeams } from './teams';
import { publicUserDto } from './users';

type NoteRow = typeof notes.$inferSelect;

/** Project notes in scope plus task-owned notes of tasks in scope. */
function projectNoteScope(db: Db, projectId: string, includeChildren: boolean) {
  return or(
    projectScopeFilter(notes.projectId, projectId, includeChildren),
    inArray(
      notes.taskId,
      db
        .select({ id: tasks.id })
        .from(tasks)
        .where(projectScopeFilter(tasks.projectId, projectId, includeChildren)),
    ),
  );
}

export type NoteInput = {
  body: string;
  taskId?: string | null;
};
export type NoteUpdateInput = {
  body?: string;
  teams?: ItemTeamsInput;
};

async function assemble(actor: Me, rows: NoteRow[], db: Db | Tx) {
  if (!rows.length) return [];
  const authors = await db
    .select()
    .from(users)
    .where(inArray(users.id, [...new Set(rows.map((row) => row.createdBy))]));
  const taskIds = rows.flatMap((row) => (row.taskId ? [row.taskId] : []));
  const owners = taskIds.length
    ? await db
        .select({
          id: tasks.id,
          title: tasks.title,
          projectId: tasks.projectId,
          status: tasks.status,
          readable: sql<boolean>`${itemFilter(actor, 'task', tasks)}`,
        })
        .from(tasks)
        .where(inArray(tasks.id, taskIds))
    : [];
  const names = await projectNames(
    [...rows.flatMap((row) => row.projectId ?? []), ...owners.map((task) => task.projectId)],
    db,
  );
  const ids = rows.map((row) => row.id);
  const grants = await itemTeamGrants('note', ids, db);
  const writable = await writableItemIds(actor, 'note', ids, db);
  return rows.map((row) => {
    const author = authors.find((candidate) => candidate.id === row.createdBy);
    if (!author) throw new Error('Note author is missing');
    const owner = owners.find((task) => task.id === row.taskId);
    const task = owner?.readable ? { id: owner.id, title: owner.title } : null;
    const projectId = row.projectId ?? owner?.projectId;
    return noteSchema.parse({
      id: row.id,
      projectId,
      projectName: names.get(projectId ?? ''),
      taskId: task?.id ?? null,
      task,
      body: row.body,
      teamOverride: row.teamOverride,
      teams: grants.get(row.id) ?? [],
      // Notes of an archived task are read-only until it is restored.
      canWrite: writable.has(row.id) && owner?.status !== 'archived',
      createdBy: publicUserDto(author),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    });
  });
}

/** The project's own notes plus the notes of its tasks, and of its children when asked. */
export async function listProjectNotes(
  actor: Me,
  projectId: string,
  includeChildren = false,
  filter: { q?: string; authorId?: string; hideTaskItems?: boolean } = {},
) {
  const db = getDb();
  await requireProject(actor, projectId, 'read', db);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select()
    .from(notes)
    .where(
      and(
        projectNoteScope(db, projectId, includeChildren),
        itemFilter(actor, 'note', notes),
        filter.q === undefined
          ? undefined
          : // The id is matched too, so a pasted id finds a note whose body does not contain it.
            or(
              ilike(notes.body, likePattern(filter.q)),
              ilike(sql`${notes.id}::text`, likePattern(filter.q)),
            ),
        filter.authorId === undefined ? undefined : eq(notes.createdBy, filter.authorId),
        // Task ownership comes from the row, not from the possibly unreadable task DTO.
        filter.hideTaskItems ? isNull(notes.taskId) : undefined,
      ),
    )
    .orderBy(desc(notes.createdAt))
    .limit(200);
  return { items: await assemble(actor, rows, db) };
}

/** Facets ignore the list filters and the list cap; same scope and item authorization. */
export async function listNoteFilterOptions(
  actor: Me,
  projectId: string,
  includeChildren = false,
  hideTaskItems = false,
) {
  const db = getDb();
  await requireProject(actor, projectId, 'read', db);
  // shortcut: facets are uncapped, add a cap if a project nears thousands of tags/authors
  const rows = await db
    .selectDistinct({ user: users })
    .from(notes)
    .innerJoin(users, eq(users.id, notes.createdBy))
    .where(
      and(
        projectNoteScope(db, projectId, includeChildren),
        itemFilter(actor, 'note', notes),
        hideTaskItems ? isNull(notes.taskId) : undefined,
      ),
    )
    .orderBy(asc(users.name), asc(users.email), asc(users.id));
  return noteFilterOptionsSchema.parse({ authors: rows.map((row) => publicUserDto(row.user)) });
}

export async function listTaskNotes(actor: Me, taskId: string) {
  const db = getDb();
  await requireItem(actor, 'task', taskId, 'read', db);
  // shortcut: no pagination, add it if any list nears 200
  const rows = await db
    .select()
    .from(notes)
    .where(and(eq(notes.taskId, taskId), itemFilter(actor, 'note', notes)))
    .orderBy(desc(notes.createdAt))
    .limit(200);
  return { items: await assemble(actor, rows, db) };
}

export async function noteDetail(actor: Me, id: string) {
  const db = getDb();
  await requireItem(actor, 'note', id, 'read', db);
  const [row] = await db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), itemFilter(actor, 'note', notes)))
    .limit(1);
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  const note = one(await assemble(actor, [row], db));
  return note;
}

/** A task-owned note's project is its task's. */
export async function noteProjectId(row: NoteRow, db: Db | Tx): Promise<string> {
  if (row.projectId) return row.projectId;
  const [task] = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, row.taskId!));
  return task!.projectId;
}

export async function validateTask(
  actor: Me,
  tx: Tx,
  projectId: string,
  taskId: string | null | undefined,
) {
  if (!taskId) return;
  // FOR SHARE, not KEY SHARE: it must conflict with an archive's row lock.
  const [task] = await tx
    .select({ projectId: tasks.projectId, status: tasks.status })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .for('share');
  if (!task || task.projectId !== projectId) throw new ApiError(400, 'INVALID_REFERENCE');
  await requireItem(actor, 'task', taskId, 'read', tx);
  rejectArchived(task.status);
}

/**
 * Locks the owning task (if any) before the note row, like `moveTask` and `deleteTask` do. A note
 * never gains a task, so the unlocked first read can only be stale towards "no task".
 */
async function lockNoteTask(tx: Tx, id: string) {
  const [owner] = await tx.select({ taskId: notes.taskId }).from(notes).where(eq(notes.id, id));
  return owner?.taskId ? lockTaskStatus(tx, owner.taskId) : undefined;
}

export async function createNote(actor: Me, projectId: string, input: NoteInput) {
  return getDb().transaction(async (tx) => {
    await requireProject(actor, projectId, 'write', tx);
    await validateTask(actor, tx, projectId, input.taskId);
    // The default rows must name the project's teams as they are at commit (L2).
    await lockProject(tx, projectId);
    // Read-only by default: normal teams read, private teams write (they have one member and can
    // only ever write). The creator keeps write through authorship, not through these rows.
    // A task note is also gated by the task's own access at read time, so the task's teams need
    // no special case here.
    const defaults = creationDefaults(await projectTeamsFor(tx, projectId, false), null, actor.id);
    const row = one(
      await tx
        .insert(notes)
        .values({
          projectId: input.taskId ? null : projectId,
          taskId: input.taskId ?? null,
          body: input.body,
          createdBy: actor.id,
          // Explicit and fixed at creation, like tasks: later project teams are not inherited.
          teamOverride: true,
        })
        .returning(),
    );
    await replaceItemTeams(tx, actor, 'note', row.id, projectId, defaults);
    const subscribers = row.taskId
      ? await taskNoteSubscriberIds(tx, actor, row.taskId, row.id)
      : [];
    const mentioned = await applyMentions(
      tx,
      actor,
      { type: 'note', id: row.id, projectId, taskId: row.taskId },
      row.body,
      null,
    );
    if (row.taskId)
      await notifyTaskNoteAdded(
        tx,
        actor,
        { id: row.id, taskId: row.taskId, projectId },
        subscribers,
        mentioned,
      );
    const note = one(await assemble(actor, [row], tx));
    return note;
  });
}

export async function updateNote(actor: Me, id: string, input: NoteUpdateInput) {
  return getDb().transaction(async (tx) => {
    const taskStatus = await lockNoteTask(tx, id);
    const [current] = await tx.select().from(notes).where(eq(notes.id, id)).for('update');
    await requireItem(actor, 'note', id, 'write', tx);
    if (current?.taskId) rejectArchived(taskStatus);
    const { teams, ...fields } = input;
    const [row] = await tx
      .update(notes)
      .set({
        ...fields,
        ...(teams === undefined ? {} : { teamOverride: teams !== null }),
        updatedAt: new Date(),
      })
      .where(eq(notes.id, id))
      .returning();
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    if (teams !== undefined)
      await replaceItemTeams(tx, actor, 'note', id, await noteProjectId(row, tx), teams);
    if (fields.body !== undefined && current)
      await applyMentions(
        tx,
        actor,
        { type: 'note', id, projectId: await noteProjectId(row, tx), taskId: row.taskId },
        row.body,
        current.body,
      );
    const note = one(await assemble(actor, [row], tx));
    return note;
  });
}

/** A task-owned note becomes a plain note of the destination, without the task. */
export async function moveNote(actor: Me, id: string, projectId: string) {
  return getDb().transaction(async (tx) => {
    const taskStatus = await lockNoteTask(tx, id);
    const [current] = await tx.select().from(notes).where(eq(notes.id, id)).for('update');
    await requireItem(actor, 'note', id, 'write', tx);
    if (!current) throw new ApiError(404, 'NOT_FOUND');
    if (current.taskId) rejectArchived(taskStatus);
    const source = await noteProjectId(current, tx);
    await requireMove(actor, source, projectId, tx);
    await deleteItemTeamsFor(tx, 'note', [id]);
    const row = one(
      await tx
        .update(notes)
        .set({ projectId, taskId: null, teamOverride: false, updatedAt: new Date() })
        .where(eq(notes.id, id))
        .returning(),
    );
    await retargetNotifications(tx, 'note', [id], projectId);
    await audit(tx, {
      actorId: actor.id,
      action: 'note.move',
      resourceType: 'note',
      resourceId: id,
      meta: { ids: [source, projectId] },
    });
    return one(await assemble(actor, [row], tx));
  });
}

export async function deleteNote(actor: Me, id: string) {
  await getDb().transaction(async (tx) => {
    const taskStatus = await lockNoteTask(tx, id);
    const [current] = await tx
      .select({ taskId: notes.taskId })
      .from(notes)
      .where(eq(notes.id, id))
      .for('update');
    await requireItem(actor, 'note', id, 'write', tx);
    if (current?.taskId) rejectArchived(taskStatus);
    await deleteItemTeamsFor(tx, 'note', [id]);
    await tx.delete(notes).where(eq(notes.id, id));
  });
}
