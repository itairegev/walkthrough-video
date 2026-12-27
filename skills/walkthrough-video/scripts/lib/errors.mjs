const HINTS = {
  STEPFILE_INVALID: 'Fix the field named in the message, then run validate again.',
  APP_UNREACHABLE: 'Start the app and check that baseUrl in the step file points at it.',
  SETUP_FAILED: 'Run the failing setup command by hand and fix it.',
  TARGET_NOT_FOUND: 'Run inspect on this page and pick a locator from its list.',
  TARGET_AMBIGUOUS: 'Make the target match one element: use a more specific role, name or label.',
  STEP_TIMEOUT: 'Check that the earlier steps lead to the expected page, or add a waitFor step.',
  NOT_REHEARSED: 'Run rehearse on this step file until it passes, then record.',
  TIMELINE_MISMATCH: 'The step file changed since filming: run rehearse and record again.',
  DEPENDENCY_MISSING: 'Run doctor and apply the fix it prints.',
  USAGE: 'Usage: cli.mjs <command> [args] [--flag value].',
  INTERNAL_ERROR: 'An unexpected failure: read the message, and the stack trace on stderr.',
};

export class WalkthroughError extends Error {
  constructor(code, message, { stepId, hint = HINTS[code], details } = {}) {
    super(message);
    this.name = 'WalkthroughError';
    this.code = code;
    this.stepId = stepId;
    this.hint = hint;
    this.details = details;
  }
}

export function fail(code, message, extra) {
  throw new WalkthroughError(code, message, extra);
}
