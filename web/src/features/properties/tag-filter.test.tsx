import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { TagFilter } from './tag-filter';

afterEach(cleanup);

const longTag = 'x'.repeat(50);

it('lets long tag chips wrap inside the container without losing name or behaviour', () => {
  const onChange = vi.fn();
  render(<TagFilter tags={[longTag, 'short']} value={undefined} onChange={onChange} />);
  const chip = screen.getByRole('button', { name: longTag });

  // Complete label stays visible and accessible; layout classes let it wrap instead of widening the page.
  expect(chip.textContent).toBe(longTag);
  expect(chip.className).toContain('max-w-full');
  expect(chip.className).toContain('whitespace-normal');
  expect(chip.className).toContain('[overflow-wrap:anywhere]');
  expect(chip.className).toContain('h-auto');
  expect(chip.className).not.toContain('whitespace-nowrap');

  fireEvent.click(chip);
  expect(onChange).toHaveBeenCalledWith(longTag);
});
