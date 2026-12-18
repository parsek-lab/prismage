import { useEffect, useState } from 'react';

/** Object URL for a local file, revoked on change/unmount; null until it belongs to the current file. */
export function useObjectUrl(file: File | null): string | null {
  const [state, setState] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- object URL needs cleanup, so it lives in the effect
    setState({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return file && state?.file === file ? state.url : null;
}
