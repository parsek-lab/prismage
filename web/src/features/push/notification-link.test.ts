import { expect, it } from 'vitest';
import { loginReturnPath, notificationDeepLink, notificationPath } from './notification-link';

const id = '00000000-0000-4000-8000-0000000000aa';

it('rebuilds only a same-origin root deep link with exactly one canonical notification id', () => {
  expect(notificationDeepLink(`/?notification=${id}`)).toBe(`/?notification=${id}`);
  expect(notificationDeepLink(`/?notification=${id.toUpperCase()}`)).toBe(`/?notification=${id}`);
  expect(notificationDeepLink(`https://prismage.invalid/?notification=${id}`)).toBe(
    `/?notification=${id}`,
  );
  expect(notificationPath(id)).toBe(`/?notification=${id}`);
});

it('rejects external origins, extra parameters, fragments and non-canonical ids', () => {
  expect(notificationDeepLink(`https://evil.example/?notification=${id}`)).toBeNull();
  expect(notificationDeepLink(`//evil.example/?notification=${id}`)).toBeNull();
  expect(notificationDeepLink(`/?notification=${id}&next=/admin`)).toBeNull();
  expect(notificationDeepLink(`/projects?notification=${id}`)).toBeNull();
  expect(notificationDeepLink(`/?notification=${id}#section`)).toBeNull();
  expect(notificationDeepLink('/?notification=not-a-uuid')).toBeNull();
  expect(notificationDeepLink(`/?other=${id}`)).toBeNull();
  expect(notificationDeepLink(null)).toBeNull();
});

it('preserves the CLI activation return and defaults everything else to the dashboard', () => {
  const cli = '/cli/activate?code=ABCD-EFGH&scope=read&days=90';
  expect(loginReturnPath(cli)).toBe(cli);
  expect(loginReturnPath(`/?notification=${id}`)).toBe(`/?notification=${id}`);
  expect(loginReturnPath('/admin/users')).toBe('/');
  expect(loginReturnPath(`https://evil.example/?notification=${id}`)).toBe('/');
  expect(loginReturnPath(null)).toBe('/');
});
