export interface ValidationIssue {
  readonly code: string;
  readonly field: string;
  readonly message: string;
}

export type Result<T, E = readonly ValidationIssue[]> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
