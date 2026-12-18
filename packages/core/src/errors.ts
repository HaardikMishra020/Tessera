/**
 * Domain errors thrown by platform code. Controllers map `status` to HTTP; jobs log `code`.
 * Never throw strings (docs/CONSTITUTION.md section 3).
 */
export class DomainError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: string,
    message: string,
    status: number,
    details?: Record<string, unknown>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class ForbiddenError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('forbidden', message, 403, details);
  }
}

export class UnauthenticatedError extends DomainError {
  constructor(message = 'Authentication required') {
    super('unauthenticated', message, 401);
  }
}

export class NotFoundError extends DomainError {
  constructor(what: string, id?: string) {
    super('not_found', id ? `${what} ${id} not found` : `${what} not found`, 404, { what, id });
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, issues: ReadonlyArray<{ path: string; message: string }> = []) {
    super('validation_failed', message, 400, { issues });
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('conflict', message, 409, details);
  }
}

export class InvariantError extends DomainError {
  /** A programming error: a precondition the platform guarantees was violated. */
  constructor(message: string, details?: Record<string, unknown>) {
    super('invariant', message, 500, details);
  }
}
