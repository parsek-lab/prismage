import { useId, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Terminal, X } from 'lucide-react';
import { CLI_VERSION } from 'shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

/** Version and notice revision both renew dismissal when the notice changes. */
const DISMISSED_KEY = `prismage-cli-${CLI_VERSION}-notice-copy-v2-dismissed`;
/** Releases whose notice includes a message about the distributed agent skill. */
const SKILL_UPDATE_RELEASES = ['0.13.2', '0.13.3', '0.14.0', '0.15.0', '0.15.1', '0.18.1'];

/**
 * Temporary release notice; the browser cannot inspect the locally installed CLI.
 * The tarball is served by this instance, so the origin is never hard-coded.
 */
export function CliUpdateBanner() {
  const { t } = useTranslation('common');
  const titleId = useId();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  if (dismissed) return null;
  return (
    <Alert
      role="region"
      aria-labelledby={titleId}
      className="rounded-none border-x-0 border-t-0 border-blue-200 bg-blue-50 px-3 py-3 text-blue-950 sm:px-6 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100"
    >
      <div className="mx-auto grid w-full max-w-3xl grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 sm:gap-x-3">
        <span className="flex size-8 items-center justify-center rounded-lg bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-200">
          <Terminal aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 py-0.5">
          <AlertTitle id={titleId} className="text-sm leading-5 font-semibold">
            {t('cliUpdate.title', { version: CLI_VERSION })}
          </AlertTitle>
          <AlertDescription className="mt-1 grid gap-0.5 leading-6 text-blue-900 dark:text-blue-100">
            <div>
              <Trans
                ns="common"
                i18nKey="cliUpdate.description"
                values={{ command: 'prismage update' }}
                components={{
                  command: (
                    <code className="min-w-0 whitespace-normal break-words rounded-md border border-blue-300 bg-white p-1 font-mono text-sm text-blue-950 dark:border-blue-700 dark:bg-blue-900 dark:text-blue-50" />
                  ),
                }}
              />
            </div>
            {SKILL_UPDATE_RELEASES.includes(CLI_VERSION) && (
              <div className="text-xs leading-5 text-blue-800 dark:text-blue-200">
                {t('cliUpdate.skillDescription')}
              </div>
            )}
          </AlertDescription>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('cliUpdate.hide')}
          className="text-blue-800 hover:bg-blue-100 hover:text-blue-950 dark:text-blue-200 dark:hover:bg-blue-900 dark:hover:text-blue-50"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(DISMISSED_KEY, 'true');
            } catch {
              // The notice still closes when browser storage is unavailable.
            }
            // Keep keyboard focus off `body` after the notice disappears.
            document.querySelector<HTMLElement>('main')?.focus();
          }}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </Alert>
  );
}
