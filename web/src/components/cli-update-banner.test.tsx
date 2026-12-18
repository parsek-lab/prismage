import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CLI_VERSION } from 'shared';
import '@/i18n';
import { CliUpdateBanner } from './cli-update-banner';

const DISMISSED_KEY = `prismage-cli-${CLI_VERSION}-notice-copy-v2-dismissed`;
const TITLE = `Update the CLI on your computer (version ${CLI_VERSION}).`;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function mount() {
  return render(
    <>
      <CliUpdateBanner />
      <main tabIndex={-1} />
    </>,
  );
}

it('shows the version in the title and the inline update command below it', () => {
  mount();
  const region = screen.getByRole('region', { name: TITLE });
  expect(region).toHaveTextContent('Run prismage update in your terminal.');
  expect(screen.getByText('prismage update').tagName).toBe('CODE');
  expect(region).not.toHaveTextContent('npm install');
  expect(
    screen.queryByRole('button', { name: 'Copy CLI installation command' }),
  ).not.toBeInTheDocument();
});

it('does not mention the agent skill when this release leaves it unchanged', () => {
  mount();
  const region = screen.getByRole('region', { name: TITLE });
  expect(region).not.toHaveTextContent('The Prismage skill will be updated automatically.');
  expect(region).not.toHaveTextContent('/cli/SKILL-INSTALL.md');
  expect(
    screen.queryByRole('button', { name: 'Copy the agent skill update prompt' }),
  ).not.toBeInTheDocument();
});

it('renews dismissal of the previous revision of this release notice', () => {
  localStorage.setItem(`prismage-cli-${CLI_VERSION}-notice-copy-v1-dismissed`, 'true');
  mount();
  expect(screen.getByRole('region')).toBeInTheDocument();
});

it('is a labelled region instead of an alert', () => {
  mount();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  const region = screen.getByRole('region', { name: TITLE });
  expect(region).toHaveAttribute('aria-labelledby', screen.getByText(TITLE).id);
});

it('remembers dismissal for the current version and moves focus to main', () => {
  const view = mount();
  expect(localStorage.getItem(DISMISSED_KEY)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hide CLI update notice' }));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
  expect(localStorage.getItem(DISMISSED_KEY)).toBe('true');
  expect(document.activeElement).toBe(screen.getByRole('main'));
  view.unmount();
  mount();
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('shows the new release notice after the immediately previous release was dismissed', () => {
  expect(CLI_VERSION).toBe('0.18.5');
  localStorage.setItem('prismage-cli-0.18.4-notice-copy-v2-dismissed', 'true');
  mount();
  expect(screen.getByRole('region', { name: TITLE })).toBeInTheDocument();
});

it('renews the notice after the previous notice for the same CLI release was dismissed', () => {
  localStorage.setItem(`prismage-cli-${CLI_VERSION}-notice-dismissed`, 'true');
  mount();
  expect(screen.getByRole('region')).toBeInTheDocument();
});

it('can be dismissed even if browser storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Hide CLI update notice' }));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});
