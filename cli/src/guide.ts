import { CliError } from './config';
import index from '../guide/index.md';
import workflow from '../guide/workflow.md';
import tasks from '../guide/tasks.md';
import notifications from '../guide/notifications.md';
import encryption from '../guide/encryption.md';
import account from '../guide/account.md';

// Bundled as text so the agent guide always ships with, and matches, this CLI build.
export const guideTopics: Record<string, string> = {
  index,
  workflow,
  tasks,
  notifications,
  encryption,
  account,
};

export function guide(topic = 'index'): { topic: string; topics: string[]; content: string } {
  if (!Object.hasOwn(guideTopics, topic))
    throw new CliError(
      `Unknown guide topic. Expected one of: ${Object.keys(guideTopics).join(', ')}.`,
    );
  return { topic, topics: Object.keys(guideTopics), content: guideTopics[topic]! };
}
