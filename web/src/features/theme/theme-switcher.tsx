import { Monitor, Moon, Palette, Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTheme } from './theme-context';
import { THEMES, type Theme } from './theme';

const ICONS = { light: Sun, dark: Moon, sgajo: Palette, system: Monitor } as const;

/** Theme radio group; also used inside the user menu on narrow screens. */
export function ThemeRadioGroup() {
  const { t } = useTranslation('common');
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuRadioGroup value={theme} onValueChange={(value) => setTheme(value as Theme)}>
      {THEMES.map((value) => {
        const Icon = ICONS[value];
        return (
          <DropdownMenuRadioItem key={value} value={value}>
            <Icon />
            {t(`theme.${value}`)}
          </DropdownMenuRadioItem>
        );
      })}
    </DropdownMenuRadioGroup>
  );
}

export function ThemeSwitcher() {
  const { t } = useTranslation('common');
  const { theme } = useTheme();
  const Current = ICONS[theme];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('theme.toggle')}>
          <Current />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <ThemeRadioGroup />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
