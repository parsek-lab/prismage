import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import { useMe } from '@/features/auth/use-me';
import { readSeenWeek, visibleChangelog, writeSeenWeek } from './changelog';

/** Navbar notice for a changelog week the reader has not seen; opening the page counts as seen. */
export function ChangelogHeaderAlert() {
  const { t } = useTranslation('changelog');
  const me = useMe();
  const { pathname } = useLocation();
  const [seen, setSeen] = useState(readSeenWeek);
  const latest = me.data ? visibleChangelog(me.data.isAdmin)[0]?.week : undefined;
  const onPage = pathname === '/changelog';
  const unseen = latest !== undefined && (seen === null || seen < latest);

  // Adjust during render so the alert stays hidden after leaving the page.
  if (onPage && unseen) setSeen(latest);
  useEffect(() => {
    if (onPage && latest && (readSeenWeek() ?? '') < latest) writeSeenWeek(latest);
  }, [onPage, latest]);

  if (!unseen || onPage) return null;
  return (
    <span className="inline-flex items-center gap-0.5">
      <Link
        to="/changelog"
        className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-sm px-1 text-center text-sm font-medium text-primary underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Sparkles className="size-4 shrink-0" aria-hidden="true" />
        {t('alert')}
      </Link>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t('dismiss')}
        onClick={() => {
          writeSeenWeek(latest);
          setSeen(latest);
        }}
      >
        <X aria-hidden="true" />
      </Button>
    </span>
  );
}
