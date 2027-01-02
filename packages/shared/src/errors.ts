export class DistralError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }

  toJSON(): Record<string, unknown> {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export interface ConflictDetails {
  page_path: string;
  page_id: string;
  expected_revision?: string;
  current_revision: string;
  expected_content_hash?: string;
  current_content_hash: string;
  current_updated_at: string;
  current_last_modified_by?: unknown;
  /** Where a waiting suggestion and the page disagree, so a person can choose. */
  clashes?: Array<{ section_heading: string; current: string; suggested: string }>;
  /** Sections whose locked text the suggestion would change. */
  locked_sections?: string[];
}

export class ConflictError extends DistralError {
  constructor(message: string, details: ConflictDetails) {
    super('REVISION_CONFLICT', message, 409, details as unknown as Record<string, unknown>);
  }
}

export class NotFoundError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('NOT_FOUND', message, 404, details);
  }
}

export class ValidationError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', message, 400, details);
  }
}

export class AuthorizationError extends DistralError {
  constructor(
    code:
      | 'INSUFFICIENT_SCOPE'
      | 'WORKSPACE_FORBIDDEN'
      | 'UNAUTHORIZED'
      | 'PROPOSALS_ONLY'
      | 'SNAPSHOT_PIN_REQUIRED'
      | 'PUBLISH_NEEDS_ADMIN',
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, code === 'UNAUTHORIZED' ? 401 : 403, details);
  }
}

export class PolicyError extends DistralError {
  constructor(
    code: 'AUTHORIZATION_POLICY_REQUIRED' | 'RAW_CAPTURE_DISABLED' | 'POLICY_VIOLATION',
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, message, 403, details);
  }
}

export class HumanLockViolationError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('HUMAN_LOCK_VIOLATION', message, 409, details);
  }
}

export class RemoteSyncConflictError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('REMOTE_DIVERGED', message, 409, details);
  }
}

/** A write that breaks _schema/ontology.yaml. details.issues lists each problem with the allowed values. */
export class OntologyViolationError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('ONTOLOGY_VIOLATION', message, 422, details);
  }
}

export class VersionConflictError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VERSION_CONFLICT', message, 409, details);
  }
}

export class InvalidStateTransitionError extends DistralError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('INVALID_STATE_TRANSITION', message, 422, details);
  }
}
