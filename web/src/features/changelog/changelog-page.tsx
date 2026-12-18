import { useTranslation } from 'react-i18next';
import { Page, Section } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { useMe } from '@/features/auth/use-me';
import { visibleChangelog, isoWeekRange } from './changelog';
import { CHANGELOG_AREAS } from './entries';

/** Curated changelog, newest week first; item texts are English only. */
export function ChangelogPage() {
  const { t, i18n } = useTranslation('changelog');
  const me = useMe();
  if (!me.data) return null;
  const range = new Intl.DateTimeFormat(i18n.language, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const weeks = visibleChangelog(me.data.isAdmin).sort((a, b) => b.week.localeCompare(a.week));
  return (
    <Page header={<PageHeader title={t('title')} description={t('description')} />}>
      {weeks.map((week) => (
        <Section
          key={week.week}
          title={t('weekTitle', {
            range: range.formatRange(...isoWeekRange(week.week)),
            week: week.week,
          })}
        >
          {CHANGELOG_AREAS.map((area) => {
            const items = week.items.filter((item) => item.area === area);
            if (items.length === 0) return null;
            return (
              <div key={area} className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold text-muted-foreground">
                  {t(`areas.${area}`)}
                </h3>
                <ul className="flex flex-col gap-1.5">
                  {items.map((item) => (
                    <li key={item.text} className="flex items-start gap-2 text-sm">
                      <Badge
                        variant={item.type === 'feat' ? 'default' : 'outline'}
                        className="mt-0.5 w-12 shrink-0"
                      >
                        {t(`type.${item.type}`)}
                      </Badge>
                      <span lang="en">{item.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </Section>
      ))}
    </Page>
  );
}
