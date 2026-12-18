import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ASSET_CONTRACT_ERROR_CODES } from 'shared';
import i18n from '@/i18n';
import { ApiErrorMessage } from '@/components/api-error';
import { ApiClientError } from '@/lib/api';

type Errors = { errors: Record<string, string> };
const messages = (locale: 'en' | 'it') =>
  (i18n.getResourceBundle(locale, 'common') as Errors).errors;

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

it('has an English and a translated Italian message for every asset error code', () => {
  const en = messages('en');
  const it = messages('it');
  for (const code of ASSET_CONTRACT_ERROR_CODES) {
    expect(en[code], `en.${code}`).toBeTruthy();
    expect(it[code], `it.${code}`).toBeTruthy();
    expect(it[code], `it.${code}`).not.toBe(en[code]);
  }
});

it('renders every asset refusal code with its translated message', async () => {
  for (const locale of ['en', 'it'] as const) {
    await i18n.changeLanguage(locale);
    for (const code of ASSET_CONTRACT_ERROR_CODES) {
      const { unmount } = render(<ApiErrorMessage error={new ApiClientError(code, 409)} />);
      expect(screen.getByText(i18n.t(`errors.${code}`))).toBeInTheDocument();
      unmount();
    }
  }
});
