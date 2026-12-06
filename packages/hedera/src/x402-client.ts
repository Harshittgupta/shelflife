import { AccountId, Client, Hbar, TransactionId, TransferTransaction } from '@hiero-ledger/sdk';
import type { PaymentRequirements } from '@x402/core/types';
import { x402Client, type SpendControls } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import {
  ExactHederaScheme,
  HBAR_ASSET_ID,
  HEDERA_TESTNET_CAIP2,
  HEDERA_TESTNET_USDC,
  type ClientHederaSigner,
} from '@x402/hedera';
import type { HederaSigner, SignerRole } from './signer.js';

export type PaidAgentRole = Exclude<SignerRole, 'hcs_submit'>;

/**
 * Standard `@x402/hedera` `ClientHederaSigner` backed by ShelfLife's `HederaSigner`.
 * Private keys never leave `HederaSigner`; every x402 payment passes through its allow-list & caps.
 */
export function createSignerBackedX402HederaSigner(params: {
  signer: HederaSigner;
  role: PaidAgentRole;
  client: Client;
}): ClientHederaSigner {
  const accountId = params.signer.getAccountId(params.role);
  if (!accountId) {
    throw new Error(`No Hedera account configured on signer for role "${params.role}"`);
  }

  return {
    accountId,
    async createPartiallySignedTransferTransaction(
      requirements: PaymentRequirements,
    ): Promise<string> {
      const feePayer = requirements.extra['feePayer'];
      if (typeof feePayer !== 'string' || !feePayer.trim()) {
        throw new Error('x402 Hedera payment requirements missing extra.feePayer');
      }

      const amount = BigInt(requirements.amount);
      if (amount <= 0n) {
        throw new Error(`Invalid x402 payment amount "${requirements.amount}"`);
      }

      const tx = new TransferTransaction();
      let assetKind: 'HBAR' | 'USDC';
      let tokenId: string | undefined;

      if (requirements.asset === HBAR_ASSET_ID || requirements.asset.toUpperCase() === 'HBAR') {
        assetKind = 'HBAR';
        tx.addHbarTransfer(accountId, Hbar.fromTinybars((-amount).toString()));
        tx.addHbarTransfer(requirements.payTo, Hbar.fromTinybars(amount.toString()));
      } else if (
        requirements.asset === HEDERA_TESTNET_USDC ||
        requirements.asset === params.signer.getUsdcTokenId()
      ) {
        assetKind = 'USDC';
        tokenId = requirements.asset;
        tx.addTokenTransfer(tokenId, accountId, -amount);
        tx.addTokenTransfer(tokenId, requirements.payTo, amount);
      } else {
        throw new Error(`Unsupported x402 Hedera asset "${requirements.asset}"`);
      }

      tx.setTransactionId(TransactionId.generate(AccountId.fromString(feePayer.trim()))).freezeWith(
        params.client,
      );

      const signed = await params.signer.authorizeAndSignTransaction(
        {
          requestingService: 'x402-client',
          reason: `x402_payment:${requirements.payTo}`,
          role: params.role,
          txType: assetKind === 'HBAR' ? 'crypto_transfer' : 'token_transfer',
          destination: requirements.payTo,
          asset: assetKind,
          tokenId,
          amountBaseUnits: amount,
        },
        tx,
      );

      return Buffer.from(await signed.toBytesAsync()).toString('base64');
    },
  };
}

/**
 * Construct a standard `@x402/fetch` payment-enabled `fetch` client registered for `hedera:testnet`
 * (`ExactHederaScheme` v2) backed by `HederaSigner`.
 *
 * `@x402/core` defaults `spendControls` to "default assets only" (USDC), so native HBAR (`0.0.0`)
 * must be explicitly opted into `allowedAssets` (with `HederaSigner` still enforcing hard caps).
 */
export function createStandardHederaX402Fetch(params: {
  signer: HederaSigner;
  role: PaidAgentRole;
  client: Client;
  fetchImpl?: typeof fetch | undefined;
  spendControls?: SpendControls | false | undefined;
  requireAsset?: string | undefined;
}): typeof fetch {
  const hederaSigner = createSignerBackedX402HederaSigner({
    signer: params.signer,
    role: params.role,
    client: params.client,
  });
  const coreClient = new x402Client()
    .register(HEDERA_TESTNET_CAIP2, new ExactHederaScheme(hederaSigner))
    .setSpendControls(
      params.spendControls ?? {
        allowedAssets: [
          {
            network: HEDERA_TESTNET_CAIP2,
            asset: HBAR_ASSET_ID,
          },
          {
            network: HEDERA_TESTNET_CAIP2,
            asset: HEDERA_TESTNET_USDC,
          },
        ],
      },
    );
  if (params.requireAsset) {
    const required = params.requireAsset;
    coreClient.registerPolicy((_version, reqs) => reqs.filter((r) => r.asset === required));
  }
  return wrapFetchWithPayment(params.fetchImpl ?? fetch, coreClient);
}
