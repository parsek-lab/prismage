import { pgEnum } from 'drizzle-orm/pg-core';
import {
  ASSET_KINDS,
  ASSET_STATUSES,
  STORED_AUDIT_ACTIONS,
  PROJECT_LEVELS,
  TOKEN_SCOPES,
  DEVICE_STATUSES,
  NOTIFICATION_TYPES,
  RESOURCE_TYPES,
  PROJECT_STATUSES,
  TASK_STATUSES,
  THEME_SETTINGS,
  USER_STATUSES,
} from 'shared';

export const assetKind = pgEnum('asset_kind', ASSET_KINDS);
export const assetStatus = pgEnum('asset_status', ASSET_STATUSES);
export const tokenScope = pgEnum('token_scope', TOKEN_SCOPES);
export const deviceStatus = pgEnum('device_status', DEVICE_STATUSES);
export const userStatus = pgEnum('user_status', USER_STATUSES);
export const auditAction = pgEnum('audit_action', STORED_AUDIT_ACTIONS);
export const teamLevel = pgEnum('team_level', PROJECT_LEVELS);
export const projectStatus = pgEnum('project_status', PROJECT_STATUSES);
export const themeSetting = pgEnum('theme_setting', THEME_SETTINGS);
export const resourceType = pgEnum('resource_type', RESOURCE_TYPES);
export const taskStatus = pgEnum('task_status', TASK_STATUSES);
export const notificationType = pgEnum('notification_type', NOTIFICATION_TYPES);
