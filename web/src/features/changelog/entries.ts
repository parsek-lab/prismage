/**
 * Curated, English-only changelog, newest week first. Draft new weeks with
 * `npm run changelog:draft`, rewrite them in plain user language and never
 * publish security-sensitive or infrastructure details.
 */

/** Display order of the areas inside a week. */
export const CHANGELOG_AREAS = [
  'tasks',
  'dashboard',
  'projects',
  'assets',
  'properties',
  'general',
  'admin',
  'cli',
] as const;

export type ChangelogArea = (typeof CHANGELOG_AREAS)[number];

export interface ChangelogItem {
  type: 'feat' | 'fix';
  area: ChangelogArea;
  text: string;
  /** Shown to admins only. */
  adminOnly?: true;
}

export interface ChangelogWeek {
  /** ISO week, `YYYY-Www`. */
  week: string;
  /** Last commit covered; the next draft starts after it. */
  commit: string;
  items: ChangelogItem[];
}

export const CHANGELOG: ChangelogWeek[] = [
  {
    week: '2026-W47',
    commit: '6891353',
    items: [
      {
        type: 'fix',
        area: 'dashboard',
        text: 'The dashboard and task lists open faster with many tasks.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'The dashboard stacks notifications, schedule and agenda full width; a switch hides notifications (the title keeps the unread count), and the agenda title links to tasks without a due date.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Choose PNG, JPEG or WebP when pasting an image; Auto picks the lighter format for photos.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'CSV previews also read semicolon-separated files.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Preview TXT files as text and CSV files as a table.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Subtasks appear nested under their parent in project task lists, and you can collapse them.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'New notes are read-only for other teams by default; their author can still edit them and widen access.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: "A task's notes are visible only to people who can see the task.",
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'A note\'s "Copy link" opens the note highlighted, in its task or project.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'The asset Size column stays empty when a size does not apply.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Click a project thumbnail in the agenda to open the project.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'The task panel links to its project at the top, asks before leaving with unsaved changes, and shows "Delete task" at the bottom.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Subscribers appear as compact chips with their avatars.',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'The project list no longer has an Edit column.',
      },
      {
        type: 'feat',
        area: 'general',
        text: 'Change your name, password and profile picture from the new Profile page.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Dashboard notifications link straight to their task, project or note, and no longer show task cards.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Opening a note from a notification shows the notes tab with the note highlighted and scrolled into view.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Tasks opened from the dashboard keep their link in the address bar, so you can share them.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Get notified when someone adds a note to a task you follow.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Note notifications now name the task the note was added to.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Manage asset names, tags and access directly from the asset details.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Remove an asset from a task without losing it, its tags or its access settings.',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Review affected assets before moving a task or deleting a task or project.',
      },
      { type: 'fix', area: 'general', text: 'Long labels wrap in dropdown menus.' },
      {
        type: 'feat',
        area: 'cli',
        text: 'CLI 0.18 adds asset rename and detach commands, plus confirmations for moves and deletions involving assets.',
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'The CLI now supports the Blocked task status',
      },
      {
        type: 'fix',
        area: 'projects',
        text: 'Deleted project details close without briefly reopening',
        adminOnly: true,
      },
      {
        type: 'fix',
        area: 'general',
        text: 'Markdown tables keep words together, and dialogs show clearer titles',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Open and edit tasks from the agenda and from notifications without leaving the dashboard.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Drag agenda tasks to today or a later day to change their due date.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Change the due date and status of a task directly from its agenda row.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'The agenda also shows tasks in progress and blocked tasks.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Switch the calendar between week and month view; your choice is remembered.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Agenda days are coloured as past, today or upcoming, weekends are dimmed, and calendar dots show task statuses.',
      },
      {
        type: 'fix',
        area: 'dashboard',
        text: 'The dashboard scrolls as one page, with compact agenda rows and smaller notification titles.',
      },
      {
        type: 'fix',
        area: 'dashboard',
        text: 'On phones, an opened notification shows in full instead of inside a small scrolling box.',
      },
      {
        type: 'fix',
        area: 'tasks',
        text: 'New task forms start in the title field.',
      },
      {
        type: 'fix',
        area: 'tasks',
        text: 'Assignee filters list you only as "Assigned to me".',
      },
      {
        type: 'fix',
        area: 'projects',
        text: 'Project pickers are sorted alphabetically.',
      },
      {
        type: 'fix',
        area: 'general',
        text: 'The CLI update notice is shorter and easier to act on.',
      },
      {
        type: 'fix',
        area: 'cli',
        text: 'Prismage skill reports stay focused on what you asked.',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Reorder agenda tasks within a day and among undated tasks.',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Delete a task from its editor, after a confirmation.',
      },
    ],
  },
  {
    week: '2026-W46',
    commit: 'cf6c148',
    items: [
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Plan your week with the agenda dashboard, notification shortcut and consistently sorted dates',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Tasks now have a Blocked status in lists and filters',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'New tasks use explicit access settings, with read-only access available for assignees',
      },
      {
        type: 'fix',
        area: 'tasks',
        text: 'Task edits stay open through confirmations, and Save changes is disabled when nothing changed',
      },
      {
        type: 'fix',
        area: 'assets',
        text: 'Mobile upload actions stay on their own row',
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'New `prismage summary` command: counts of unread notifications and overdue, due-soon, todo and doing tasks for every profile in one step',
      },
      {
        type: 'fix',
        area: 'cli',
        text: '`notifications inbox` removed: use `prismage summary`',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Dashboard notifications: task titles open the task editor',
      },
      {
        type: 'fix',
        area: 'cli',
        text: 'Agent skill: the skill command now shows only how many unread notifications, overdue, due-soon, todo and doing tasks each profile has, without marking anything read',
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'New `prismage update` command: updates the CLI from the server of the profile in use',
      },
      {
        type: 'feat',
        area: 'general',
        text: 'Weekly changelog page, linked from the user menu, with a navbar alert for unseen updates',
      },
      {
        type: 'fix',
        area: 'cli',
        text: 'Agent skill: the notification inbox runs only when you invoke the skill with its command, so loading it automatically no longer marks notifications read',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Subtasks: split a task into subtasks, see what it depends on and complete the whole tree with confirmation',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Redesigned task list: single-line colour-coded rows, status selector, assignee avatars and aligned columns',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Task filters in a popover with chips, saved in the page URL; tag filters keep a stable order',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Archived status for tasks, and a Show done toggle (done tasks are hidden by default)',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Estimated duration and latest start date, with effort rolled up from subtasks',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Tasks due today are highlighted; due dates are shown as plain text',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Prominent New task bar; new tasks open as a draft that you save explicitly',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Task sheet with Main, Assets and Notes tabs, counters and creator line',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Open or change the parent task directly from the list and the task header',
      },
      { type: 'feat', area: 'tasks', text: 'Copy the task id from the editor header' },
      { type: 'fix', area: 'tasks', text: 'Confirmation before discarding unsaved task edits' },
      {
        type: 'fix',
        area: 'tasks',
        text: 'Long tag filters and task details wrap on phones',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: "New dashboard: notification inbox with the selected item's context next to your assigned tasks",
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'The dashboard lists only projects with a to-do assigned to you',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Opening a notification marks it read; notifications can be deleted from the dashboard',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Task subscribers are notified when a note is added',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Browser push notifications (Chrome), with per-type settings',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Unread count on the Dashboard menu item; colour-coded notification types',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'Search and filters on the Properties, Assets and Notes tabs, with an option to hide task items',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'Child projects are indented in the projects table and linked next to Include children',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'Edit action on each project row; clickable cover thumbnails',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'Project deletion is reserved to admin mode',
        adminOnly: true,
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Preview files before uploading, including the project cover',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Paste images and text as files, and drop files anywhere on the tab',
      },
      { type: 'feat', area: 'assets', text: 'Upload several files at once with an inline queue' },
      {
        type: 'feat',
        area: 'assets',
        text: 'Markdown preview that follows the theme, with tables and images',
      },
      { type: 'feat', area: 'properties', text: 'Copy a property value from the grid' },
      { type: 'feat', area: 'general', text: 'Italian language, selectable per user' },
      { type: 'feat', area: 'general', text: 'Sticky header and compact user menu' },
      { type: 'feat', area: 'general', text: 'In-app page for missing content' },
      { type: 'feat', area: 'general', text: 'Every list search also matches ids' },
      {
        type: 'fix',
        area: 'general',
        text: 'Security and reliability improvements to sign-in, uploads and saving',
      },
      {
        type: 'feat',
        area: 'admin',
        text: 'Agent service users, with tokens issued from the Users page',
        adminOnly: true,
      },
      {
        type: 'feat',
        area: 'admin',
        text: "Private teams labelled with their owner's name",
        adminOnly: true,
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'Subtasks, archived status, tags and status filters for tasks',
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'Notification list, inbox across profiles and cleanup of old read notifications (0.13.0)',
      },
      { type: 'feat', area: 'cli', text: 'Client-side encrypted property values' },
      {
        type: 'feat',
        area: 'cli',
        text: 'Built-in agent guide (prismage guide) and an install page for the agent skill',
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'In-app notice when a new CLI version is available, with the install command to copy',
      },
    ],
  },
  {
    week: '2026-W45',
    commit: '3109424',
    items: [
      { type: 'feat', area: 'tasks', text: 'Tasks with notes, attachments, subscribers and tags' },
      { type: 'feat', area: 'tasks', text: 'Tasks page across all projects, sorted by due date' },
      { type: 'feat', area: 'tasks', text: 'A task can belong to several projects' },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Personal drag-and-drop order for tasks without a due date',
      },
      {
        type: 'feat',
        area: 'tasks',
        text: 'Mention team members with @ in notes and descriptions',
      },
      {
        type: 'feat',
        area: 'dashboard',
        text: 'Dashboard cards with cover and to-do count',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'First release: projects with cover image, status and dashboard',
      },
      { type: 'feat', area: 'projects', text: 'Project page with header, edit dialog and tabs' },
      {
        type: 'feat',
        area: 'projects',
        text: 'Projects can be nested one level under a parent',
      },
      {
        type: 'feat',
        area: 'projects',
        text: 'Move tasks, notes, properties and assets between projects',
      },
      {
        type: 'feat',
        area: 'assets',
        text: 'Private file storage with tags, thumbnails and details',
      },
      { type: 'feat', area: 'assets', text: 'Use an external image as project cover' },
      { type: 'feat', area: 'properties', text: 'Key-value properties with tags' },
      { type: 'feat', area: 'general', text: 'Sign-in with Google or password' },
      {
        type: 'feat',
        area: 'general',
        text: 'Team-based access to projects and items, with a private team for every user',
      },
      {
        type: 'feat',
        area: 'general',
        text: 'Light, dark and Sgajo themes, saved on your profile',
      },
      { type: 'feat', area: 'general', text: 'Global search' },
      { type: 'feat', area: 'general', text: 'Copy link and Copy ID on every item' },
      { type: 'feat', area: 'general', text: 'Relative age next to dates' },
      {
        type: 'feat',
        area: 'admin',
        text: "Admins can edit users' name, email, admin flag, teams and password",
        adminOnly: true,
      },
      {
        type: 'feat',
        area: 'admin',
        text: 'Admin mode, audit page and per-user project access',
        adminOnly: true,
      },
      {
        type: 'feat',
        area: 'cli',
        text: 'Command-line client with browser or token login',
      },
    ],
  },
];
