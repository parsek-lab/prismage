import { useEffect, useRef, type RefObject } from 'react';

const dialogOf = (node: EventTarget | null) =>
  (node instanceof Element ? node : null)?.closest('[role="dialog"],[role="alertdialog"]') ?? null;
const hasFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes('Files') ||
  !!event.dataTransfer?.files?.length;

/**
 * Makes the whole window the drop target while mounted, so blank space, tab strip and header all
 * count. A drop is delivered only when it lands in the same dialog as `scope` (none for a page,
 * the sheet for a sheet), so other dialogs never upload; the browser's open-file default is
 * cancelled everywhere except on native file inputs.
 */
export function useFileDrop(
  scope: RefObject<HTMLElement | null>,
  onFiles: (files: File[]) => void,
) {
  const latest = useRef(onFiles);
  useEffect(() => {
    latest.current = onFiles;
  });
  useEffect(() => {
    const native = (event: DragEvent) =>
      event.target instanceof HTMLInputElement && event.target.type === 'file';
    const over = (event: DragEvent) => {
      if (hasFiles(event) && !native(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event) || native(event)) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length && scope.current && dialogOf(event.target) === dialogOf(scope.current))
        latest.current(files);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [scope]);
}
