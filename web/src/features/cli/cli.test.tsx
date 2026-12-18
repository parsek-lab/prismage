import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  MemoryRouter,
  Route,
  Routes,
  RouterProvider,
  createMemoryRouter,
  useLocation,
} from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { ThemeProvider } from '@/features/theme/theme-provider';
import { routes } from '@/routes';
import { UserMenu } from '@/features/auth/user-menu';
import { ProtectedRoute } from '@/features/auth/protected-route';
import { UsersPage } from '@/features/users/users-page';
import { TokensPage } from './tokens-page';
import { CliInstallPage } from './install-page';
import { CLI_GUIDE_ORIGIN_KEY, resolveGuideReturnPath } from './navigation';
import { ActivatePage } from './activate-page';
import { LoginPage } from '@/features/auth/login-page';
import { reply } from '@/test/http';

const id = '00000000-0000-4000-8000-000000000001';
const date = '2026-11-06T10:00:00.000Z';
const me: Me = {
  id,
  email: 'member@example.test',
  name: 'Member',
  isAdmin: false,
  avatarUrl: null,
  locale: 'en',
  theme: 'system',
};
const person = {
  ...me,
  googleSub: null,
  status: 'active',
  createdAt: date,
  updatedAt: date,
  lastLoginAt: date,
};
function mount(element: React.ReactNode, path = '/') {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  queryClient.setQueryData(['me'], me);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const path = String(url);
      if (path === '/api/users') return reply({ items: [person] });
      if (path.startsWith('/api/cli/device'))
        return reply({
          clientName: 'Test machine',
          createdAt: date,
          scope: 'read',
          expiresInDays: 90,
        });
      return reply({ items: [] });
    }),
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('copies the exact user ID and page link from accessible menu actions', async () => {
  const clipboard = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: clipboard },
    configurable: true,
  });
  mount(<UsersPage />);
  // Table rows keep Copy ID in the actions menu.
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy ID' }));
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(id));
  fireEvent.keyDown(await screen.findByRole('button', { name: /^Actions for/ }), {
    key: 'Enter',
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
  await waitFor(() =>
    expect(clipboard).toHaveBeenLastCalledWith(`${window.location.origin}/admin/users`),
  );
});
it.each([false, true])('shows token settings to every user (isAdmin=%s)', async (isAdmin) => {
  queryClient.setQueryData(['me'], { ...me, isAdmin });
  mount(<UserMenu />);
  fireEvent.keyDown(await screen.findByRole('button', { name: /Member/ }), { key: 'Enter' });
  await screen.findByRole('menuitem', { name: 'Sign out' });
  expect(screen.getByRole('menuitem', { name: 'API tokens' })).toHaveAttribute(
    'href',
    '/settings/tokens',
  );
});
it.each(['/settings/tokens', '/cli/activate?code=BCDF-GHJK'])(
  'lets every active user open %s',
  async (path) => {
    queryClient.setQueryData(['me'], me);
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/" element={<UserMenu />} />
            <Route element={<ProtectedRoute />}>
              <Route path="/settings/tokens" element={<TokensPage />} />
              <Route path="/cli/activate" element={<ActivatePage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole('heading', {
        name: path.startsWith('/settings') ? 'API tokens' : 'Approve CLI login',
      }),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalled();
  },
);
it('preserves the device request through the login link', async () => {
  queryClient.setQueryData(['me'], null);
  mount(<LoginPage />, '/login?next=%2Fcli%2Factivate%3Fcode%3DBCDF-GHJK');
  const link = await screen.findByRole('link', { name: 'Sign in with Google' });
  expect(new URL(link.getAttribute('href')!, 'http://localhost').searchParams.get('next')).toBe(
    '/cli/activate?code=BCDF-GHJK',
  );
});
it('shows the token once, copies it, then clears it on dialog close', async () => {
  const secret = `pmg_${'a'.repeat(43)}`;
  const clipboard = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: clipboard },
    configurable: true,
  });
  const fetcher = vi.fn<typeof fetch>(async (_url, init) =>
    init?.method === 'POST'
      ? reply(
          {
            id,
            name: 'Machine',
            prefix: 'aaaaaaaa',
            scope: 'read',
            createdAt: date,
            expiresAt: date,
            lastUsedAt: null,
            revokedAt: null,
            token: secret,
          },
          201,
        )
      : reply({ items: [] }),
  );
  vi.stubGlobal('fetch', fetcher);
  mount(<TokensPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Create token' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Machine' } });
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  expect(await screen.findByText(secret)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copy token' }));
  await waitFor(() => expect(clipboard).toHaveBeenCalledWith(secret));
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await waitFor(() => expect(screen.queryByText(secret)).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }));
  expect(screen.queryByText(secret)).not.toBeInTheDocument();
  expect(screen.getByLabelText('Name')).toHaveValue('');
});
it('shows device metadata and requires code confirmation before approval', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_url, init) =>
    init?.method === 'POST'
      ? reply(null, 204)
      : reply({ clientName: 'Test machine', createdAt: date, scope: 'read', expiresInDays: 90 }),
  );
  vi.stubGlobal('fetch', fetcher);
  mount(<ActivatePage />, '/cli/activate?code=BCDF-GHJK&scope=write&days=30');
  expect(await screen.findByText('Test machine')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Check the entered fields.');
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  fireEvent.change(screen.getByLabelText('Type the code shown in your terminal to confirm'), {
    target: { value: 'bcdfghjk' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Request handled');
  const call = fetcher.mock.calls.find(([, init]) => init?.method === 'POST')!;
  expect(JSON.parse(call[1]!.body as string)).toEqual({
    userCode: 'BCDFGHJK',
    scope: 'write',
    expiresInDays: 30,
  });
});

function openTab(name: string) {
  // Radix activates a tab on mouse down; a bare click event would not switch it.
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
}

it('CLI guide: back button, both user login commands with copy, test command, skill prompt', async () => {
  const writeText = vi.fn<(value: string) => Promise<void>>(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  mount(<CliInstallPage />, '/cli');
  expect(screen.getByRole('link', { name: 'Back to the app' }).getAttribute('href')).toBe('/');
  openTab('User authentication');
  expect(screen.getByText(/write token can change data/)).toBeTruthy();
  expect(screen.getByText(/--scope write --days 30/)).toBeTruthy();
  expect(screen.getByText('prismage projects list')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy read login command' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(`prismage login --url ${window.location.origin}`),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Copy write login command' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      `prismage login --url ${window.location.origin} --scope write --days 30`,
    ),
  );
  openTab('Agent skill');
  fireEvent.click(screen.getByRole('button', { name: 'Copy example prompt' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      'Show me the todo tasks of project <name> and their tags',
    ),
  );
});

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>
  );
}

function mountGuideFrom(path: string) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/tasks"
            element={
              <>
                <UserMenu />
                <LocationProbe />
              </>
            }
          />
          <Route path="/cli" element={<CliInstallPage />} />
          <Route
            path="/"
            element={
              <>
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('closes the CLI guide back to the page, query and hash it was opened from', async () => {
  queryClient.setQueryData(['me'], me);
  mountGuideFrom('/tasks?tab=todo&q=x#top');
  fireEvent.keyDown(await screen.findByRole('button', { name: /Member/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Prismage for AI agents' }));
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'Back to the app' }));
  await waitFor(() =>
    expect(screen.getByTestId('location')).toHaveTextContent('/tasks?tab=todo&q=x#top'),
  );
});

it('closes the CLI guide to the app root when opened directly', async () => {
  mountGuideFrom('/cli');
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'Back to the app' }));
  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
});

it('opens the full guide as HTML and the agent guide as Markdown', async () => {
  mountGuideFrom('/cli');
  const html = await screen.findByRole('link', { name: 'Full installation and usage guide' });
  expect(html).toHaveAttribute('href', '/cli/INSTALL.html');
  expect(html).toHaveAttribute('target', '_blank');
  expect(html.getAttribute('rel')?.split(' ')).toEqual(
    expect.arrayContaining(['noopener', 'noreferrer']),
  );
  const markdown = screen.getByRole('link', {
    name: 'Full installation and usage guide for your AI agent',
  });
  expect(markdown).toHaveAttribute('href', '/cli/INSTALL.md');
  expect(markdown).toHaveAttribute('target', '_blank');
  expect(markdown.getAttribute('rel')?.split(' ')).toEqual(
    expect.arrayContaining(['noopener', 'noreferrer']),
  );
});

it('never resolves an external or malformed guide origin', () => {
  expect(resolveGuideReturnPath(undefined)).toBe('/');
  expect(resolveGuideReturnPath(null)).toBe('/');
  expect(resolveGuideReturnPath({})).toBe('/');
  expect(
    resolveGuideReturnPath({ [CLI_GUIDE_ORIGIN_KEY]: { pathname: 'https://evil.test' } }),
  ).toBe('/');
  expect(resolveGuideReturnPath({ [CLI_GUIDE_ORIGIN_KEY]: { pathname: '//evil.test/a' } })).toBe(
    '/',
  );
  expect(resolveGuideReturnPath({ [CLI_GUIDE_ORIGIN_KEY]: { pathname: '/\\evil.test' } })).toBe(
    '/',
  );
  expect(
    resolveGuideReturnPath({ [CLI_GUIDE_ORIGIN_KEY]: { pathname: 'javascript:alert(1)' } }),
  ).toBe('/');
  expect(
    resolveGuideReturnPath({
      [CLI_GUIDE_ORIGIN_KEY]: { pathname: '/projects/1', search: '?tab=assets', hash: '#a' },
    }),
  ).toBe('/projects/1?tab=assets#a');
  expect(
    resolveGuideReturnPath({ [CLI_GUIDE_ORIGIN_KEY]: { pathname: '/tasks', search: 'tab=1' } }),
  ).toBe('/tasks');
});

it('CLI guide: states the task handover rules of the agent skill', () => {
  mount(<CliInstallPage />, '/cli');
  openTab('Agent skill');
  expect(screen.getByText(/read the task notes before starting/)).toBeTruthy();
  expect(screen.getByText(/1–3 short bullets/)).toBeTruthy();
  expect(screen.queryByText(/then add a note with the worker/)).toBeNull();
});

it('CLI guide: agent tab keeps the sign-in essentials and copies safe commands', async () => {
  const writeText = vi.fn<(value: string) => Promise<void>>(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  mount(<CliInstallPage />, '/cli');
  openTab('Agent authentication');
  expect(
    screen.getByText(/Never run login, logout or browser approval from an agent/),
  ).toBeTruthy();
  expect(screen.getByText(/takes a profile name you choose/)).toBeTruthy();
  expect(screen.getByText(/tell the agent that exact name/)).toBeTruthy();
  expect(
    screen.getByText(
      'Use the Prismage CLI with profile agent to tell me about its next todo task.',
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy agent login command' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy agent example prompt' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.calls.map(([value]) => String(value))).toEqual([
    `prismage --profile agent login --url ${window.location.origin} --with-token`,
    'Use the Prismage CLI with profile agent to tell me about its next todo task.',
  ]);
  // Delegable technical details stay available in the disclosure, not deleted.
  expect(screen.queryByRole('button', { name: 'Copy agent identity check command' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Technical and security details' }));
  expect(screen.getByText(/service-<id>@agents\.invalid/)).toBeTruthy();
  expect(screen.getByText(/Compare the exact user ID/)).toBeTruthy();
  expect(screen.getByText(/a name or email suffix alone is not proof/)).toBeTruthy();
  expect(screen.getByText(/without printing token values/)).toBeTruthy();
  expect(screen.getByText(/never refreshed/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Copy agent identity check command' }));
  fireEvent.click(screen.getByRole('button', { name: 'Copy agent read command' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4));
  expect(writeText.mock.calls.map(([value]) => String(value)).slice(2)).toEqual([
    'prismage --profile agent whoami --json',
    'prismage --profile agent projects list --json',
  ]);
  const copied = writeText.mock.calls.map(([value]) => String(value)).join('\n');
  expect(copied).not.toMatch(/pmg_|<token>|token=|--token\b/i);
  expect(screen.getByRole('button', { name: 'Technical and security details' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
});

it('CLI guide: splits the page into four keyboard-accessible tabs', () => {
  mount(<CliInstallPage />, '/cli');
  expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
    'Installation',
    'User authentication',
    'Agent authentication',
    'Agent skill',
  ]);
  const install = screen.getByRole('tab', { name: 'Installation' });
  const agentAuth = screen.getByRole('tab', { name: 'Agent authentication' });
  expect(install).toHaveAttribute('aria-selected', 'true');
  const panels = screen.getAllByRole('tabpanel');
  expect(panels).toHaveLength(1);
  expect(panels[0]).toHaveAttribute('id', install.getAttribute('aria-controls') ?? '');
  expect(panels[0]).toHaveAttribute('aria-labelledby', install.id);
  expect(
    screen.getByText(`npm install -g ${window.location.origin}/cli/prismage-cli.tgz`),
  ).toBeTruthy();
  expect(screen.queryByText(/write token can change data/)).toBeNull();
  // A focused tab is activated from the keyboard (Enter and Space).
  agentAuth.focus();
  fireEvent.keyDown(agentAuth, { key: 'Enter' });
  expect(screen.getByRole('tab', { name: 'Agent authentication' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', agentAuth.id);
  expect(screen.queryByText(/write token can change data/)).toBeNull();
  const skill = screen.getByRole('tab', { name: 'Agent skill' });
  skill.focus();
  fireEvent.keyDown(skill, { key: ' ' });
  expect(screen.getByRole('tab', { name: 'Agent skill' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', skill.id);
  expect(screen.getByRole('button', { name: 'Copy skill install command' })).toBeTruthy();
  expect(screen.queryByText(/write token can change data/)).toBeNull();
});

it('CLI guide: no API tokens link inside the guide', () => {
  mount(<CliInstallPage />, '/cli');
  for (const name of [
    'Installation',
    'User authentication',
    'Agent authentication',
    'Agent skill',
  ]) {
    openTab(name);
    expect(screen.queryByRole('link', { name: 'API tokens' })).toBeNull();
  }
});

it('CLI guide: renders as a normal page with the standard page header', () => {
  mount(<CliInstallPage />, '/cli');
  expect(
    screen.getByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      'Install the Prismage CLI, sign in, and let your AI agent work with your projects.',
    ),
  ).toBeInTheDocument();
  // The modal-like close button is replaced by the header action link.
  expect(screen.queryByRole('button', { name: 'Back to the app' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Back to the app' })).toHaveAttribute('href', '/');
});

it('CLI guide: labels the user-menu entry with the page title', async () => {
  mount(<UserMenu />);
  fireEvent.keyDown(await screen.findByRole('button', { name: /Member/ }), { key: 'Enter' });
  expect(await screen.findByRole('menuitem', { name: 'Prismage for AI agents' })).toHaveAttribute(
    'href',
    '/cli',
  );
});

it('CLI guide: uses numbered steps and bullet details instead of long paragraphs', () => {
  mount(<CliInstallPage />, '/cli');
  const lists = () => within(screen.getByRole('tabpanel')).getAllByRole('list');
  const tags = () => lists().map((list) => list.tagName);
  expect(tags()).toEqual(['OL', 'UL']);
  expect(within(screen.getByRole('tabpanel')).getAllByRole('listitem').length).toBeGreaterThan(3);
  for (const step of [
    'Install the CLI from this instance:',
    'Or download the package and install it yourself:',
  ]) {
    expect(within(lists()[0]!).getByText(step)).toBeInTheDocument();
  }
  for (const detail of [/Node.js 22 or newer/, /Update by running the same install command/]) {
    expect(within(lists()[1]!).getByText(detail)).toBeInTheDocument();
  }
  expect(within(lists()[1]!).getAllByRole('link')).toHaveLength(2);
  openTab('User authentication');
  expect(tags()).toEqual(['OL', 'UL']);
  expect(within(lists()[1]!).getAllByRole('listitem')).toHaveLength(2);
  expect(within(lists()[1]!).getByText(/expire after 90 days/)).toBeInTheDocument();
  expect(within(lists()[1]!).getByText(/revoke tokens in API tokens/)).toBeInTheDocument();
  openTab('Agent authentication');
  expect(tags()).toEqual(['OL']);
  expect(within(lists()[0]!).getAllByRole('listitem')).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'Technical and security details' }));
  expect(tags()).toEqual(['OL', 'UL']);
  expect(within(lists()[1]!).getAllByRole('listitem')).toHaveLength(5);
  for (const detail of [
    /Read tokens allow GET and HEAD only/,
    /Write tokens allow only actions/,
    /never refreshed/,
    /stops access immediately/,
    /headless machine/,
  ]) {
    expect(within(lists()[1]!).getByText(detail)).toBeInTheDocument();
  }
  openTab('Agent skill');
  expect(tags()).toEqual(['OL', 'UL']);
  expect(within(lists()[1]!).getAllByRole('listitem')).toHaveLength(2);
});

type GuideAuth = 'authenticated' | 'guest' | 'error' | 'pending';

/** Mounts the real route tree for /cli, stubbing every API call. */
function mountGuideRoute(
  auth: GuideAuth,
  options: { routerPath?: string; staleMe?: boolean } = {},
) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (options.staleMe) cache.setQueryData(['me'], me);
  let resolvePending: ((response: Response) => void) | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path !== '/api/auth/me') return reply({ items: [], unreadCount: 0 });
      if (auth === 'authenticated') return reply(me);
      if (auth === 'guest') return new Response('{}', { status: 401 });
      if (auth === 'error') return new Response('{}', { status: 500 });
      return new Promise<Response>((resolve) => {
        resolvePending = resolve;
      });
    }),
  );
  const router = createMemoryRouter(routes, {
    initialEntries: [options.routerPath ?? '/cli'],
  });
  render(
    <QueryClientProvider client={cache}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { router, resolvePending: () => resolvePending?.(reply(me)) };
}

const appNav = () => [
  screen.queryByRole('link', { name: 'Dashboard' }),
  screen.queryByRole('link', { name: 'Projects' }),
  screen.queryByRole('link', { name: 'Tasks' }),
];

it('shows the real application header to signed-in users on /cli', async () => {
  const { router } = mountGuideRoute('authenticated');
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/cli');
  // Standard application shell: logo, product navigation and the user menu.
  expect(screen.getByRole('img', { name: 'Prismage logo mark' })).toBeInTheDocument();
  for (const [link, href] of appNav().map((node, index) => [
    node,
    ['/', '/projects', '/tasks'][index],
  ])) {
    expect(link).toHaveAttribute('href', href);
  }
  // The guide content keeps working inside the shell, with a single main landmark.
  expect(document.querySelectorAll('main')).toHaveLength(1);
  expect(screen.getByRole('tab', { name: 'Installation' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  fireEvent.keyDown(screen.getByRole('button', { name: /Member/ }), { key: 'Enter' });
  expect(await screen.findByRole('menuitem', { name: 'API tokens' })).toBeInTheDocument();
});

it('serves the standalone guide to signed-out visitors on /cli', async () => {
  const { router } = mountGuideRoute('guest');
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/cli');
  expect(screen.queryByRole('link', { name: 'Sign in with Google' })).toBeNull();
  for (const link of appNav()) expect(link).toBeNull();
  expect(screen.queryByRole('button', { name: /Member/ })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Agent authentication' })).toBeInTheDocument();
});

it('keeps the guide reachable while the identity request is pending', async () => {
  const { router, resolvePending } = mountGuideRoute('pending');
  expect(await screen.findByRole('status')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/cli');
  expect(screen.queryByRole('link', { name: 'Sign in with Google' })).toBeNull();
  resolvePending();
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Prismage for AI agents' }),
  ).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();
});

it('reports a failed identity request instead of showing a signed-out guide', async () => {
  const { router } = mountGuideRoute('error');
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/cli');
  expect(screen.queryByRole('heading', { level: 1, name: 'Prismage for AI agents' })).toBeNull();
  for (const link of appNav()) expect(link).toBeNull();
  expect(screen.queryByRole('link', { name: 'Sign in with Google' })).toBeNull();
});

it('never trusts a stale identity when the auth refetch fails', async () => {
  const { router } = mountGuideRoute('error', { staleMe: true });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/cli');
  for (const link of appNav()) expect(link).toBeNull();
  expect(screen.queryByRole('button', { name: /Member/ })).toBeNull();
});

it.each([
  ['/projects', '/login?next=%2Fprojects'],
  ['/settings/tokens', '/login?next=%2Fsettings%2Ftokens'],
  ['/admin/users', '/login?next=%2Fadmin%2Fusers'],
  ['/cli/activate?code=BCDF-GHJK', '/login?next=%2Fcli%2Factivate%3Fcode%3DBCDF-GHJK'],
])('keeps %s protected for signed-out visitors', async (path, expected) => {
  const { router } = mountGuideRoute('guest', { routerPath: path });
  await waitFor(() =>
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(expected),
  );
});
