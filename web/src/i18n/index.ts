import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from 'shared';
import common from './locales/en/common.json';
import auth from './locales/en/auth.json';
import users from './locales/en/users.json';
import projects from './locales/en/projects.json';
import teams from './locales/en/teams.json';
import cli from './locales/en/cli.json';
import assets from './locales/en/assets.json';
import settings from './locales/en/settings.json';
import properties from './locales/en/properties.json';
import notes from './locales/en/notes.json';
import tasks from './locales/en/tasks.json';
import notifications from './locales/en/notifications.json';
import dashboard from './locales/en/dashboard.json';
import search from './locales/en/search.json';
import audit from './locales/en/audit.json';
import push from './locales/en/push.json';
import changelog from './locales/en/changelog.json';
import commonIt from './locales/it/common.json';
import authIt from './locales/it/auth.json';
import usersIt from './locales/it/users.json';
import projectsIt from './locales/it/projects.json';
import teamsIt from './locales/it/teams.json';
import cliIt from './locales/it/cli.json';
import assetsIt from './locales/it/assets.json';
import settingsIt from './locales/it/settings.json';
import propertiesIt from './locales/it/properties.json';
import notesIt from './locales/it/notes.json';
import tasksIt from './locales/it/tasks.json';
import notificationsIt from './locales/it/notifications.json';
import dashboardIt from './locales/it/dashboard.json';
import searchIt from './locales/it/search.json';
import auditIt from './locales/it/audit.json';
import pushIt from './locales/it/push.json';
import changelogIt from './locales/it/changelog.json';
import { NAMESPACES } from './namespaces';

export { NAMESPACES, type Namespace } from './namespaces';

const resources = {
  en: {
    common,
    auth,
    users,
    projects,
    teams,
    cli,
    assets,
    settings,
    properties,
    notes,
    tasks,
    notifications,
    dashboard,
    search,
    audit,
    push,
    changelog,
  },
  it: {
    common: commonIt,
    auth: authIt,
    users: usersIt,
    projects: projectsIt,
    teams: teamsIt,
    cli: cliIt,
    assets: assetsIt,
    settings: settingsIt,
    properties: propertiesIt,
    notes: notesIt,
    tasks: tasksIt,
    notifications: notificationsIt,
    dashboard: dashboardIt,
    search: searchIt,
    audit: auditIt,
    push: pushIt,
    changelog: changelogIt,
  },
};

void i18n.use(initReactI18next).init({
  resources,
  lng: DEFAULT_LOCALE,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  ns: [...NAMESPACES],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  returnNull: false,
});

export default i18n;
