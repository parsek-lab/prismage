import { sql, type SQL } from 'drizzle-orm';
import type { Me } from 'shared';
import { notes, notifications, projects, tasks } from '../db/schema';
import { itemFilter } from './items';
import { visibleProjectsFilter } from './projects';

/** One EXISTS per notification type: revoked access hides the row immediately. */
export function readableNotificationFilter(actor: Me): SQL {
  return sql`case ${notifications.type}
    when 'task_note_added' then exists (
      select 1 from ${notes} where ${notes.id} = ${notifications.resourceId}
        and ${itemFilter(actor, 'note', notes)}
        and (${notes.taskId} is null or exists (
          select 1 from ${tasks} where ${tasks.id} = ${notes.taskId}
            and ${itemFilter(actor, 'task', tasks)})))
    when 'note_mentioned' then exists (
      select 1 from ${notes} where ${notes.id} = ${notifications.resourceId}
        and ${itemFilter(actor, 'note', notes)})
    when 'task_mentioned' then exists (
      select 1 from ${tasks} where ${tasks.id} = ${notifications.resourceId}
        and ${itemFilter(actor, 'task', tasks)})
    when 'task_status_changed' then exists (
      select 1 from ${tasks} where ${tasks.id} = ${notifications.resourceId}
        and ${itemFilter(actor, 'task', tasks)})
    when 'task_assigned' then exists (
      select 1 from ${tasks} where ${tasks.id} = ${notifications.resourceId}
        and ${itemFilter(actor, 'task', tasks)})
    when 'project_shared' then exists (
      select 1 from ${projects} where ${projects.id} = ${notifications.projectId}
        and ${visibleProjectsFilter(actor)})
    else false end`;
}
