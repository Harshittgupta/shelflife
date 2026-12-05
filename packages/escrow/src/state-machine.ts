export const ESCROW_STATES = [
  'Created',
  'Funded',
  'Claimed',
  'Confirmed',
  'Released',
  'Expired',
  'Refunded',
  'Disputed',
  'Resolved',
] as const;

export type EscrowState = (typeof ESCROW_STATES)[number];

export type EscrowAsset = 'USDC' | 'HBAR';

export const ESCROW_RESOLUTION_OUTCOMES = ['released_to_shop', 'refunded_to_buyer'] as const;
export type EscrowResolutionOutcome = (typeof ESCROW_RESOLUTION_OUTCOMES)[number];

/**
 * Exact §4.6 & §4.14 escrow state transition table (matches SQL trigger `enforce_escrow_state_transition`):
 * - `Created -> Funded | Expired | Disputed`
 * - `Funded -> Claimed | Expired | Disputed` (code issued moves Funded -> Claimed)
 * - `Claimed -> Confirmed | Expired | Disputed` (shop code scan moves Claimed -> Confirmed)
 * - `Confirmed -> Released | Disputed` (release executes only on Confirmed)
 * - `Expired -> Refunded`
 * - `Disputed -> Resolved`
 * - `Released`, `Refunded`, `Resolved` are terminal.
 */
export const ESCROW_TRANSITION_MAP: Record<EscrowState, readonly EscrowState[]> = {
  Created: ['Funded', 'Expired', 'Disputed'],
  Funded: ['Claimed', 'Expired', 'Disputed'],
  Claimed: ['Confirmed', 'Expired', 'Disputed'],
  Confirmed: ['Released', 'Disputed'],
  Released: [],
  Expired: ['Refunded'],
  Refunded: [],
  Disputed: ['Resolved'],
  Resolved: [],
};

export class InvalidEscrowTransitionError extends Error {
  readonly from: EscrowState;
  readonly to: EscrowState;

  constructor(from: EscrowState, to: EscrowState, detail?: string) {
    super(
      detail
        ? `Invalid escrow transition ${from} -> ${to}: ${detail}`
        : `Invalid escrow transition: ${from} -> ${to}`,
    );
    this.name = 'InvalidEscrowTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class EscrowPolicyViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EscrowPolicyViolationError';
  }
}

/** Return true iff `from -> to` is a valid non-self transition in §4.6 / §4.14. */
export function canTransitionEscrowState(from: EscrowState, to: EscrowState): boolean {
  return ESCROW_TRANSITION_MAP[from].includes(to);
}

/**
 * Assert a state transition is valid under §4.6 and §4.14.
 * Rejects self-transitions (e.g. `Released -> Released`) so double release/refund is never treated as valid.
 */
export function assertValidEscrowTransition(
  from: EscrowState,
  to: EscrowState,
  context?: { nowMs?: number | undefined; deadlineMs?: number | undefined },
): void {
  if (to === 'Released' && from === 'Disputed') {
    throw new InvalidEscrowTransitionError(
      from,
      to,
      'disputed orders cannot be released until resolved',
    );
  }
  if (!canTransitionEscrowState(from, to)) {
    throw new InvalidEscrowTransitionError(from, to);
  }
  if (
    (to === 'Expired' || to === 'Refunded') &&
    context?.nowMs !== undefined &&
    context.deadlineMs !== undefined &&
    context.nowMs < context.deadlineMs
  ) {
    throw new EscrowPolicyViolationError(
      `Cannot transition to ${to} before order deadline (${String(context.deadlineMs)})`,
    );
  }
}
