import type { ApiError, ErrorCode } from '../shared/api.ts';

/** A refusal with a reason the page can explain. */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly detail: string | undefined;

  constructor(status: number, code: ErrorCode, detail?: string) {
    super(detail ? `${code} (${detail})` : code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }

  toApi(): ApiError {
    return this.detail === undefined ? { code: this.code } : { code: this.code, detail: this.detail };
  }
}

export const notFound = () => new AppError(404, 'not-found');
