import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Search } from 'lucide-react';
import { searchResponseSchema, type SearchResult } from 'shared';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { api } from '@/lib/api';
import { searchResultPath } from './search-result-path';

const MIN_CHARS = 2;

export function SearchPalette() {
  const { t } = useTranslation('search');
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((value) => !value);
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);

  const results = useQuery({
    queryKey: ['search', q],
    queryFn: async () =>
      searchResponseSchema.parse(await api(`/search?${new URLSearchParams({ q })}`)),
    enabled: open && q.length >= MIN_CHARS,
    staleTime: 0,
  });
  const items = results.data?.items ?? [];

  function change(next: boolean) {
    setOpen(next);
    if (!next) {
      setText('');
      setQ('');
    }
  }
  function choose(result: SearchResult) {
    change(false);
    void navigate(searchResultPath(result));
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => change(true)} aria-label={t('open')}>
        <Search />
        <span className="max-lg:sr-only">{t('open')}</span>
        <kbd className="font-mono text-xs text-muted-foreground max-lg:hidden">{t('shortcut')}</kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={change}
        title={t('title')}
        description={t('description')}
        className="rounded-none!"
      >
        {/* The server filters and ranks; cmdk must not re-filter or re-sort. */}
        <Command shouldFilter={false} className="rounded-none!">
          <CommandInput value={text} onValueChange={setText} placeholder={t('placeholder')} />
          <CommandList>
            {q.length < MIN_CHARS && <p className="py-6 text-center text-sm">{t('minChars')}</p>}
            {results.isError && (
              <p role="alert" className="py-6 text-center text-sm text-destructive">
                {t('error')}
              </p>
            )}
            {results.isSuccess && !items.length && <CommandEmpty>{t('empty')}</CommandEmpty>}
            {items.length > 0 && (
              <CommandGroup>
                {items.map((result) => (
                  <CommandItem
                    key={`${result.type}:${result.id}`}
                    value={`${result.type}:${result.id}`}
                    onSelect={() => choose(result)}
                    className="rounded-none!"
                  >
                    <span className="w-20 shrink-0 text-xs text-muted-foreground">
                      {t(`types.${result.type}`)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{result.title}</span>
                      {result.snippet && (
                        <span className="block truncate text-xs text-muted-foreground">
                          {result.snippet}
                        </span>
                      )}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
