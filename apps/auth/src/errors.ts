export class AuthError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message = code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function fail(code: string, status = 400): never {
  throw new AuthError(code, status);
}
