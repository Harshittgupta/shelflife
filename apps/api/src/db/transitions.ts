export type OrderStatus =
  | 'Created'
  | 'Funded'
  | 'Claimed'
  | 'Confirmed'
  | 'Released'
  | 'Expired'
  | 'Refunded'
  | 'Disputed'
  | 'Resolved'
  | 'Cancelled';

export type EscrowState =
  | 'Created'
  | 'Funded'
  | 'Claimed'
  | 'Confirmed'
  | 'Released'
  | 'Expired'
  | 'Refunded'
  | 'Disputed'
  | 'Resolved';

const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  Created: ['Funded', 'Claimed', 'Expired', 'Cancelled', 'Disputed'],
  Funded: ['Claimed', 'Expired', 'Disputed'],
  Claimed: ['Confirmed', 'Expired', 'Disputed'],
  Confirmed: ['Released', 'Disputed'],
  Released: [],
  Expired: ['Refunded'],
  Refunded: [],
  Disputed: ['Resolved'],
  Resolved: [],
  Cancelled: [],
};

const ESCROW_TRANSITIONS: Record<EscrowState, readonly EscrowState[]> = {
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

/** Check whether an order status transition is permitted by §4.6. */
export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  return from === to || ORDER_TRANSITIONS[from].includes(to);
}

/** Check whether an escrow state transition is permitted by §4.6. */
export function canTransitionEscrow(from: EscrowState, to: EscrowState): boolean {
  return from === to || ESCROW_TRANSITIONS[from].includes(to);
}

/** Assert an order status transition is permitted, throwing if invalid. */
export function assertOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canTransitionOrder(from, to)) {
    throw new Error(`Invalid order transition: ${from} -> ${to}`);
  }
}

/** Assert an escrow state transition is permitted, throwing if invalid. */
export function assertEscrowTransition(from: EscrowState, to: EscrowState): void {
  if (!canTransitionEscrow(from, to)) {
    throw new Error(`Invalid escrow transition: ${from} -> ${to}`);
  }
}
