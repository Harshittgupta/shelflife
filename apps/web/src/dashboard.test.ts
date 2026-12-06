import { describe, expect, it } from 'vitest';
import { renderDashboardHtml, type DashboardViewState } from './dashboard-render.js';

describe('ShelfLife live public dashboard renderer (§16)', () => {
  it('renders cold-start loading state cleanly with no hardcoded metrics', () => {
    const html = renderDashboardHtml({
      ledgerState: { status: 'loading' },
      agentsState: { status: 'loading' },
      quoteProbe: { status: 'loading', probeUrl: 'https://example.test/quote', accepts: [] },
      hasAdminToken: false,
      adminBusy: false,
      adminStatusMessage: '',
    });

    expect(html).toContain('Hedera testnet');
    expect(html).toContain('ENS on Sepolia');
    expect(html).toContain(
      'indian kirana shops'.toLowerCase().replace('indian kirana shops', 'Indian kirana shops'),
    );
    expect(html).toContain('Loading live Hedera Mirror Node');
    expect(html).toContain('Fetching live HTTP 402 payment requirements');
    expect(html).not.toContain('Agent Identities');
    expect(html).not.toContain('admin-run-cycle-btn');
    expect(html).toContain('href="/shop"');
  });

  it('renders every section strictly from fixture API responses and omits empty agent identities', () => {
    const state: DashboardViewState = {
      ledgerState: {
        status: 'ready',
        data: {
          network: 'testnet',
          source: 'hedera_mirror_node_and_hcs',
          marketAccount: {
            accountId: '0.0.991100',
            balanceTinybars: '987654321',
            usdcUnits: '450000',
            hashscanUrl: 'https://hashscan.io/testnet/account/0.0.991100',
          },
          treasuryAccount: {
            accountId: '0.0.992200',
            balanceTinybars: '123000000',
            hashscanUrl: 'https://hashscan.io/testnet/account/0.0.992200',
          },
          totals: {
            countedRecords: 5,
            excludedVerificationRecords: 1,
            excludedInternalRecords: 1,
            revenueByAsset: { HBAR: '222000000', USDC: '330000' },
            costsByAsset: { HBAR: '200000000' },
            setupTestingCostsByAsset: { HBAR: '89000000' },
            operatingCostsByAsset: { HBAR: '111000000' },
            trailing7dRevenueByAsset: { HBAR: '222000000', USDC: '330000' },
            trailing7dCostsByAsset: { HBAR: '200000000' },
          },
          demoPeriod: {
            demoPeriodStart: '2026-12-06T05:00:00.000Z',
            paidCallsCount: 3,
            revenueByAsset: { HBAR: '222000000', USDC: '330000' },
            operatingCostsByAsset: { HBAR: '111000000' },
            operatingNetByAsset: { HBAR: '111000000', USDC: '330000' },
          },
          capital: {
            capitalTinybars: '2000000000',
            internalSelfTestTinybars: '94000000',
            escrowReturnsTinybars: '233972',
            postDemoTopUpTinybars: '0',
            postDemoTopUpsDetected: false,
            postDemoTopUpTxIds: [],
            transfers: [
              {
                txId: '0.0.11733219-1796496046-991135564',
                hashscanUrl:
                  'https://hashscan.io/testnet/transaction/0.0.11733219-1796496046-991135564',
                consensusTimestamp: '1796496051.117776104',
                txType: 'CRYPTOTRANSFER',
                category: 'top_up',
                fromAccounts: ['0.0.11733219'],
                amountTinybars: '1500000000',
              },
            ],
          },
          reconciliation: {
            startingBalanceTinybars: '0',
            capitalTinybars: '2000000000',
            internalSelfTestTinybars: '94000000',
            escrowReturnsTinybars: '233972',
            outsideRevenueTinybars: '222000000',
            costsTinybars: '111000000',
            treasurySweepsTinybars: '0',
            expectedBalanceTinybars: '987654321',
            actualBalanceTinybars: '987654321',
            differenceTinybars: '0',
            reconciled: true,
          },
          usdEstimate: {
            isEstimate: true,
            usdcAssumedUsd: '1.00',
            hbarPriceUsd: '0.0500',
            rateTimestamp: '1796540000.000000000',
            outsideRevenueMicroUsd: '441000',
            costsMicroUsd: '55500',
            netMicroUsd: '385500',
            outsideRevenueUsd: '$0.44',
            costsUsd: '$0.10',
            netUsd: '$0.34',
            demoOperatingRevenueUsd: '$0.44',
            demoOperatingCostsUsd: '$0.06',
            demoOperatingNetUsd: '$0.39',
            revenuePerPaidCallUsd: '$0.147',
            operatingCostPerPaidCallUsd: '$0.019',
          },
          recentEntries: [
            {
              topic: 'agent-decisions',
              topicId: '0.0.8801',
              sequenceNumber: 42,
              consensusTimestamp: '1799000000.000000001',
              hashscanTopicUrl: 'https://hashscan.io/testnet/topic/0.0.8801',
              hashscanTxUrl:
                'https://hashscan.io/testnet/transaction/0.0.991100-1799000000-000000001',
              isExcluded: false,
              record: {
                type: 'agent_decision',
                outcome: 'raise_price_step',
                reason: 'Fixture reason: low runway triggered step-up',
                ts: '2026-12-06T09:00:00.000Z',
              },
            },
            {
              topic: 'forecast-calls',
              topicId: '0.0.8802',
              sequenceNumber: 17,
              consensusTimestamp: '1798999999.000000001',
              hashscanTopicUrl: 'https://hashscan.io/testnet/topic/0.0.8802',
              hashscanTxUrl:
                'https://hashscan.io/testnet/transaction/0.0.7162784-1798999999-000000001',
              isExcluded: false,
              record: {
                type: 'forecast_call',
                asset: 'HBAR',
                amount: '222000000',
                ts: '2026-12-06T08:55:00.000Z',
              },
            },
          ],
        },
      },
      agentsState: {
        status: 'ready',
        data: {
          configured: true,
          network: 'sepolia',
          parentName: 'fixture-agents.eth',
          agents: [
            {
              role: 'market',
              ensName: 'market.fixture-agents.eth',
              ensAppUrl: 'https://sepolia.app.ens.domains/market.fixture-agents.eth',
              resolverAddress: '0x0000000000000000000000000000000000000001',
              hederaAddressHex: '0x00000000000000000000000000000000000f1fa4',
              hederaAccountId: '0.0.991140',
              texts: {
                description: 'Fixture market description',
                'agent-endpoint[x402]': 'https://fixture.example.test/quote',
                'agent-capabilities': 'x402-seller,treasury-controller',
                'hcs.topic.fees': '0.0.8803',
              },
              paymentPreferencesHex: '0x0001000002012800',
              paymentPreferences: [
                { version: 1, chainId: 296, addressHex: null, hederaId: '0.0.0' },
              ],
            },
          ],
        },
      },
      quoteProbe: {
        status: 'ready',
        probeUrl: 'https://fixture.example.test/quote?listPricePaise=10000',
        httpStatus: 402,
        accepts: [
          {
            scheme: 'exact',
            network: 'hedera:testnet',
            amount: '77000000',
            asset: '0.0.0',
            payTo: '0.0.991100',
          },
          {
            scheme: 'exact',
            network: 'hedera:testnet',
            amount: '55000',
            asset: '0.0.429274',
            payTo: '0.0.991100',
          },
        ],
      },
      hasAdminToken: false,
      adminBusy: false,
      adminStatusMessage: '',
    };

    const html = renderDashboardHtml(state);
    // Books & derived Net strictly match fixtures
    expect(html).toContain('9.87654321 HBAR');
    expect(html).toContain('987654321 tinybars');
    expect(html).toContain('2.22 HBAR');
    expect(html).toContain('0.33 USDC');
    expect(html).toContain('1.11 HBAR (111000000 tinybars)'); // Demo Net HBAR = 222M - 111M
    expect(html).toContain('Demo-Period Operating P&amp;L');
    expect(html).toContain('Rev/call $0.147');
    expect(html).toContain('Op cost/call $0.019');
    expect(html).toContain('Setup/testing: 0.89 HBAR');
    expect(html).toContain('0 top-ups from OUR_ACCOUNTS since 2026-12-06T05:00:00.000Z');
    expect(html).toContain('Capital from Our Accounts');
    expect(html).toContain('20 HBAR');
    expect(html).toContain('0.0.11733219-1796496046-991135564');
    expect(html).toContain('Reconciled (0 diff)');
    expect(html).toContain('All-time USD Net Est:');
    expect(html).toContain('$0.34');
    expect(html).toContain('HBAR ≈ $0.0500 via Mirror Node');
    expect(html).toContain('0.0.992200');
    expect(html).toContain('2026-12-06T09:00:00.000Z');
    // Decisions & Paid API
    expect(html).toContain('raise_price_step');
    expect(html).toContain('Fixture reason: low runway triggered step-up');
    expect(html).toContain('0.77 HBAR');
    expect(html).toContain('0.055 USDC');
    expect(html).toContain('wrapFetchWithPayment');
    // Agent identities & links
    expect(html).toContain('market.fixture-agents.eth');
    expect(html).toContain('https://sepolia.app.ens.domains/market.fixture-agents.eth');
    expect(html).toContain('0.0.8801');
    expect(html).toContain('0.0.8803');
    // No hardcoded production numbers leaked
    expect(html).not.toContain('0.0.11747969');
    expect(html).not.toContain('104000000');

    // Empty agents hides the Agent Identities section completely
    const emptyAgentsHtml = renderDashboardHtml({
      ...state,
      agentsState: {
        status: 'ready',
        data: { configured: false, network: 'sepolia', parentName: null, agents: [] },
      },
    });
    expect(emptyAgentsHtml).not.toContain('Agent Identities');

    // Post-demo top-up warning flag renders loudly when detected
    if (state.ledgerState.status !== 'ready' || !state.ledgerState.data.capital) {
      throw new Error('expected ready ledger capital fixture');
    }
    const flaggedHtml = renderDashboardHtml({
      ...state,
      ledgerState: {
        status: 'ready',
        data: {
          ...state.ledgerState.data,
          capital: {
            ...state.ledgerState.data.capital,
            postDemoTopUpsDetected: true,
            postDemoTopUpTinybars: '500000000',
            postDemoTopUpTxIds: ['0.0.11733219-1796545000-000000001'],
          },
        },
      },
    });
    expect(flaggedHtml).toContain('Warning — post-demo capital top-up detected');
    expect(flaggedHtml).toContain('0.0.11733219-1796545000-000000001');
  });

  it('shows the admin run-cycle button only when localStorage token is present', () => {
    const base: DashboardViewState = {
      ledgerState: { status: 'loading' },
      agentsState: { status: 'loading' },
      quoteProbe: { status: 'loading', probeUrl: 'https://example.test/quote', accepts: [] },
      hasAdminToken: false,
      adminBusy: false,
      adminStatusMessage: '',
    };

    expect(renderDashboardHtml(base)).not.toContain('admin-run-cycle-btn');

    const withToken = renderDashboardHtml({
      ...base,
      hasAdminToken: true,
      adminStatusMessage: 'Cycle result: no action',
    });
    expect(withToken).toContain('id="admin-run-cycle-btn"');
    expect(withToken).toContain('Cycle result: no action');
    expect(withToken).toContain('Pending Shops (0)');
  });

  it('hides Live Listings when empty and renders badge + pending approvals cleanly', () => {
    const base: DashboardViewState = {
      ledgerState: { status: 'loading' },
      agentsState: { status: 'loading' },
      listingsState: {
        status: 'ready',
        data: { listings: [], pilotListingCount: 0, teamDemoListingCount: 0 },
      },
      quoteProbe: { status: 'loading', probeUrl: 'https://example.test/quote', accepts: [] },
      hasAdminToken: false,
      adminBusy: false,
      adminStatusMessage: '',
    };

    expect(renderDashboardHtml(base)).not.toContain('Live Listings');
    expect(renderDashboardHtml(base)).not.toContain('Pending Shops');

    const withListingsAndAdmin = renderDashboardHtml({
      ...base,
      hasAdminToken: true,
      listingsState: {
        status: 'ready',
        data: {
          pilotListingCount: 0,
          teamDemoListingCount: 1,
          listings: [
            {
              id: 'list-1',
              batchId: 'batch-1',
              shopId: 'shop-demo',
              shopName: 'Team Demo Kirana',
              shopType: 'team_demo',
              badge: 'Team demo shop',
              productName: 'Parle-G Gold 200g',
              category: 'biscuits',
              gtin: '8901719125416',
              qty: 6,
              dateType: 'best_before',
              expiryDate: '2026-12-10',
              listPricePaise: 4000,
              currentPricePaise: 3200,
              floorPaise: 1500,
              nextPriceDropAtIst: '2026-12-06T16:00:00+05:30',
              delistAtIst: '2026-12-09T23:59:59+05:30',
              pickupDeadlineIst: '2026-12-10T11:59:59+05:30',
              photoUrl: '/batches/batch-1/photo',
            },
          ],
        },
      },
      adminShopsState: {
        pilotCount: 0,
        teamDemoCount: 1,
        shops: [
          {
            id: 'shop-pending-1',
            name: 'Ramesh General Store',
            shopType: 'pilot',
            badge: null,
            status: 'pending',
            fssaiStatus: 'submitted',
            coldChainApproved: false,
            approvedBy: null,
            approvedAt: null,
            createdAt: '2026-12-06T09:00:00.000Z',
          },
        ],
      },
    });

    expect(withListingsAndAdmin).toContain('Live Listings');
    expect(withListingsAndAdmin).toContain('Pilot listings: <strong>0</strong>');
    expect(withListingsAndAdmin).toContain('Team demo shop');
    expect(withListingsAndAdmin).toContain('Parle-G Gold 200g');
    expect(withListingsAndAdmin).toContain('₹32.00');
    expect(withListingsAndAdmin).toContain('Pending Shops (1)');
    expect(withListingsAndAdmin).toContain('Ramesh General Store');
    expect(withListingsAndAdmin).toContain('data-approve-shop-id="shop-pending-1"');
    expect(withListingsAndAdmin).toContain('href="/buyer"');
    expect(withListingsAndAdmin).not.toContain('Live Claims');

    const withClaimsAndDemoOrders = renderDashboardHtml({
      ...base,
      hasAdminToken: true,
      ledgerState: {
        status: 'ready',
        data: {
          network: 'testnet',
          source: 'hedera_mirror_node_and_hcs',
          marketAccount: {
            accountId: '0.0.991100',
            balanceTinybars: '500000000',
            usdcUnits: '0',
            hashscanUrl: 'https://hashscan.io/testnet/account/0.0.991100',
          },
          treasuryAccount: null,
          totals: {
            countedRecords: 1,
            excludedVerificationRecords: 0,
            excludedInternalRecords: 1,
            revenueByAsset: {},
            costsByAsset: {},
            trailing7dRevenueByAsset: {},
            trailing7dCostsByAsset: {},
          },
          internalDemoOrders: {
            orderCount: 1,
            feesByAsset: { HBAR: '4000000' },
            costsByAsset: { HBAR: '1000000' },
            netByAsset: { HBAR: '3000000' },
          },
          recentEntries: [],
        },
      },
      claimsState: {
        status: 'ready',
        data: {
          claims: [
            {
              orderId: 'ord-1',
              listingId: 'list-1',
              productName: 'Parle-G Bulk Pack',
              category: 'biscuits',
              qty: 10,
              pricePaise: 10000,
              totalPaise: 100000,
              amountTinybars: '2000000000',
              asset: 'HBAR',
              orderStatus: 'Released',
              escrowAccount: '0.0.123456',
              escrowState: 'Released',
              shopName: 'Team Demo Kirana',
              shopBadge: 'Team demo shop',
              buyerName: 'Team Demo Buyer',
              buyerType: 'team_demo',
              buyerBadge: 'Team demo buyer',
              internalDemoOrder: true,
              deadlineIst: '2026-12-07T12:00:00+05:30',
              hashscan: {
                escrowAccountUrl: 'https://hashscan.io/testnet/account/0.0.123456',
                createTxUrl: 'https://hashscan.io/testnet/transaction/0.0.1-1-1',
                associateTxUrl: null,
                fundingTxUrl: 'https://hashscan.io/testnet/transaction/0.0.2-2-2',
                releaseTxUrl: 'https://hashscan.io/testnet/transaction/0.0.3-3-3',
                refundTxUrl: null,
              },
            },
          ],
        },
      },
      adminBuyersState: {
        pilotCount: 1,
        teamDemoCount: 0,
        buyers: [
          {
            id: 'buyer-pending-1',
            name: 'Ashram Kitchen',
            type: 'ngo',
            buyerType: 'pilot',
            badge: null,
            status: 'pending',
            hederaAccount: null,
            dailyLimitPaise: 200000,
            createdAt: '2026-12-06T09:00:00.000Z',
          },
        ],
      },
    });

    expect(withClaimsAndDemoOrders).toContain('Live Claims (Rail B Escrow)');
    expect(withClaimsAndDemoOrders).toContain('Team demo buyer');
    expect(withClaimsAndDemoOrders).toContain('Team demo shop');
    expect(withClaimsAndDemoOrders).toContain('Internal Demo Orders (1 OUR_ACCOUNTS orders)');
    expect(withClaimsAndDemoOrders).toContain('Pending Buyers (1)');
    expect(withClaimsAndDemoOrders).toContain('data-approve-buyer-id="buyer-pending-1"');

    const withVerifiedLookup = renderDashboardHtml({
      ...withClaimsAndDemoOrdersStateFixture(),
      shopsCountsState: { pilotCount: 0, teamDemoCount: 1, testEntryCount: 4 },
      buyersCountsState: { pilotCount: 0, teamDemoCount: 1, testEntryCount: 3 },
      ensLookup: {
        status: 'ready',
        query: 'market.fixture-agents.eth',
        data: {
          configured: true,
          network: 'sepolia',
          ensName: 'market.fixture-agents.eth',
          ensAppUrl: 'https://sepolia.app.ens.domains/market.fixture-agents.eth',
          resolverAddress: '0x0000000000000000000000000000000000000001',
          hederaAccountId: '0.0.991100',
          hederaAddressHex: '0x00000000000000000000000000000000000f1f4c',
          endpoint: 'https://example.test/quote',
          probeUrl: 'https://example.test/quote',
          paymentPreferences: [{ version: 1, chainId: 296, addressHex: null, hederaId: '0.0.0' }],
          probe: {
            ok: true,
            httpStatus: 402,
            accepts: [
              {
                scheme: 'exact',
                network: 'hedera:testnet',
                amount: '100000000',
                asset: '0.0.0',
                payTo: '0.0.991100',
              },
            ],
            error: null,
          },
          verification: {
            verified: true,
            payToMatchesEns: true,
            assetMatchesEns: true,
            badgeText: 'verified: 402 pay-to matches ENS',
            reasons: [],
            checks: [],
          },
        },
      },
    });
    expect(withVerifiedLookup).toContain('Find this agent by name');
    expect(withVerifiedLookup).toContain('verified: 402 pay-to matches ENS');
    expect(withVerifiedLookup).toContain('https://example.test/quote');
    expect(withVerifiedLookup).toContain('Test entries excluded: 4 shops, 3 buyers');
  });
});

function withClaimsAndDemoOrdersStateFixture(): DashboardViewState {
  return {
    ledgerState: { status: 'loading' },
    agentsState: { status: 'loading' },
    quoteProbe: { status: 'loading', probeUrl: 'https://example.test/quote', accepts: [] },
    hasAdminToken: false,
    adminBusy: false,
    adminStatusMessage: '',
  };
}
