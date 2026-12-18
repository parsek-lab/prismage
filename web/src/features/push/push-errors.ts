export type PushBrowserStage = 'worker' | 'permission' | 'subscription' | 'payload';

const SAFE_NAMES = new Set([
  'AbortError',
  'InvalidStateError',
  'NotAllowedError',
  'NotSupportedError',
  'NetworkError',
  'SecurityError',
  'TimeoutError',
  'DataError',
  'TypeError',
]);

/** Only a fixed operation and allowlisted exception name; never browser messages or keys. */
export class PushBrowserError extends Error {
  readonly code: string;

  constructor(
    readonly stage: PushBrowserStage,
    error: unknown,
  ) {
    super('Browser push enrollment failed');
    this.name = 'PushBrowserError';
    const name = error instanceof Error || error instanceof DOMException ? error.name : '';
    this.code = SAFE_NAMES.has(name) ? name : 'UnknownError';
  }
}
