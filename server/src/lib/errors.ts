import { API_ERROR_CODES, ASSET_CONTRACT_ERROR_CODES, type AssigneeAccessError } from 'shared';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { wantsAssetContract } from './asset-contract';

/** Error codes defined by the shared API contract. */
export const ERROR_CODES = API_ERROR_CODES;

export type ErrorCode = (typeof ERROR_CODES)[number];

export type ErrorBody = {
  error: {
    code: ErrorCode;
    message?: string;
    taskIds?: string[];
    issues?: { path: string; code: string }[];
    /** Only on `ASSIGNEE_READ_ONLY`. */
    assigneeAccess?: AssigneeAccessError;
  };
};

export type ErrorDetails = Omit<ErrorBody['error'], 'code'>;

/** An API error that maps directly onto the standard error response. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;
  readonly details: ErrorDetails;

  constructor(status: ContentfulStatusCode, code: ErrorCode, details: ErrorDetails = {}) {
    super(details.message ?? code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorBody(code: ErrorCode, details: ErrorDetails = {}): ErrorBody {
  return { error: { code, ...details } };
}

/** One-line `Name: message`, capped, with control characters stripped. */
export function describeError(error: unknown): string {
  const text =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : `Non-error thrown: ${typeof error}`;
  return text.replace(/\p{Cc}+/gu, ' ').slice(0, 500);
}

/** Serializes an error, hiding unexpected failures behind INTERNAL_ERROR. */
export function errorResponse(c: Context, error: unknown): Response {
  const apiError =
    error instanceof ApiError
      ? error
      : new ApiError(500, 'INTERNAL_ERROR', { message: 'Unexpected server error' });

  if (apiError.status >= 500) {
    // Log only the error name and message (no stack, SQL parameters, headers or cookies).
    console.error(apiError.code, describeError(error));
  }

  // Clients that did not opt in would parse an unknown code as INTERNAL_ERROR: same status, `CONFLICT`.
  const code =
    !wantsAssetContract() &&
    (ASSET_CONTRACT_ERROR_CODES as readonly string[]).includes(apiError.code)
      ? 'CONFLICT'
      : apiError.code;
  return c.json(errorBody(code, apiError.details), apiError.status);
}
