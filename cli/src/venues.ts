import { address, getProgramDerivedAddress, type Address } from '@solana/kit';
import { Buffer } from 'node:buffer';
import { addressBytes, KFARMS_PROGRAM_ID, KLEND_PROGRAM_ID } from './constants.js';
import type { ExitRpc } from './rpc.js';

export const KAMINO_LEND_MARKETS: readonly { name: string; market: Address }[] = [
  { name: 'Main Market', market: address('7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF') },
  { name: 'JLP Market', market: address('DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek') },
  { name: 'Maple Market', market: address('6WEGfej9B9wjxRs6t4BYpb9iCXd8CpTpJ8fVSNzHCC5y') },
  { name: 'Huma Market', market: address('52FSGeeokLpgvgAMdqxyt5Hoc2TbUYj5b8yxrEdZ37Vf') },
  { name: 'OnRe Market', market: address('47tfyEG9SsdEnUm9cw5kY9BXngQGqu3LBoop9j5uTAv8') },
  { name: 'Figure Market', market: address('CqAoLuqWtavaVE8deBjMKe8ZfSt9ghR6Vb8nfsyabyHA') },
];

export const KAMINO_EARN_VAULT_FARMS: readonly {
  name: string;
  vault: Address;
  farm: Address;
}[] = [
  {
    name: 'Steakhouse USDC',
    vault: address('HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E'),
    farm: address('9FVjHqduhDPMVqvu3cXiEBjU6nvxvGdCCLRwd9WpVRZj'),
  },
  {
    name: 'Steakhouse High Yield USDC',
    vault: address('BEEfo7xwgK2ZP13Pxo7qqTPzAteKJmXjVWtMWcXSvbn2'),
    farm: address('AfHyEfJxNsFoqzcaczHhyxz6Hbmpjh7Qpk71SLD753Ny'),
  },
  {
    name: 'RWA USDC',
    vault: address('DWSXb18xZApz29vnQpgR2m6MynCT7PznaXt7Ut7M7KaP'),
    farm: address('ArwyAHmnFmbKbUxC2fnK5VUEpspHrnoFtJ22bvEyriKk'),
  },
  {
    name: 'Allez USDC',
    vault: address('A1USdzqDHmw5oz97AkqAGLxEQZfFjASZFuy4T6Qdvnpo'),
    farm: address('CFeJb2yzZJBuqLyZuXMfv1CRUpif7E8HgfwXqHD7Ubea'),
  },
  {
    name: 'USDC Prime',
    vault: address('9E69U4GzWhryRaPe8DYpco6Z9vTZY6gg8w6W2QsBACEj'),
    farm: address('6XmZCys8MMyMZuUGcMJGSDjXRfTxHNkK6xHNn9RmwJK8'),
  },
  {
    name: 'Solana Mobile USDC Earn',
    vault: address('3SMNuqK7m13KorY9gX8DzjQAVXGbhgRVni65Pk6LTBgC'),
    farm: address('GXMTWzXiPnpt1TAR7R7dXAkFjH53HMmZkD8A8EeuXkbt'),
  },
  {
    name: 'Galaxy USDT',
    vault: address('FPQNECVaw9qCHTJ7JRQXQUV94YffmhX3he5khUgx4m3j'),
    farm: address('2CrFm3WpRvsdDx3T8G3BNct9KSncRzutkucZSv9mHEWQ'),
  },
];

export interface DiscoveredKaminoObligation {
  marketName: string;
  market: Address;
  obligation: Address;
}

export async function deriveKaminoObligation(owner: Address, market: Address): Promise<Address> {
  const zero = new Uint8Array(32);
  const [pda] = await getProgramDerivedAddress({
    programAddress: KLEND_PROGRAM_ID,
    seeds: [
      new Uint8Array([0]),
      new Uint8Array([0]),
      addressBytes(owner),
      addressBytes(market),
      zero,
      zero,
    ],
  });
  return pda;
}

export async function discoverKaminoObligations(
  rpc: Pick<ExitRpc, 'getAccountInfo'>,
  smartAccount: Address,
): Promise<DiscoveredKaminoObligation[]> {
  const found: DiscoveredKaminoObligation[] = [];
  for (const listing of KAMINO_LEND_MARKETS) {
    const obligation = await deriveKaminoObligation(smartAccount, listing.market);
    const info = await rpc.getAccountInfo(obligation);
    if (info && info.data.length > 0) {
      found.push({
        marketName: listing.name,
        market: listing.market,
        obligation,
      });
    }
  }
  return found;
}

export interface DiscoveredKaminoVaultFarm {
  vaultName: string;
  vault: Address;
  farm: Address;
  userState: Address;
}

export async function deriveKaminoFarmUserState(farm: Address, owner: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: KFARMS_PROGRAM_ID,
    seeds: [new Uint8Array(Buffer.from('user')), addressBytes(farm), addressBytes(owner)],
  });
  return pda;
}

export async function discoverKaminoVaultFarms(
  rpc: Pick<ExitRpc, 'getAccountInfo'>,
  smartAccount: Address,
): Promise<DiscoveredKaminoVaultFarm[]> {
  const found: DiscoveredKaminoVaultFarm[] = [];
  for (const listing of KAMINO_EARN_VAULT_FARMS) {
    const userState = await deriveKaminoFarmUserState(listing.farm, smartAccount);
    const info = await rpc.getAccountInfo(userState);
    if (info && info.data.length > 0) {
      found.push({
        vaultName: listing.name,
        vault: listing.vault,
        farm: listing.farm,
        userState,
      });
    }
  }
  return found;
}

export function describeStrandedVenues(params: {
  hasPhoenix: boolean;
  kaminoObligations: readonly DiscoveredKaminoObligation[];
  kaminoVaultFarms?: readonly DiscoveredKaminoVaultFarm[];
}): string | null {
  const notes: string[] = [];
  if (params.hasPhoenix) {
    notes.push(
      'Phoenix collateral stays in the trader account. This CLI sweeps the wallet, not an open perps position.',
    );
  }
  if (params.kaminoObligations.length > 0) {
    const markets = params.kaminoObligations.map((o) => o.marketName).join(', ');
    notes.push(
      `Kamino Lend obligation(s) found (${markets}) and left in place. This CLI sweeps wallet balances, not Kamino positions.`,
    );
  }
  if (params.kaminoVaultFarms && params.kaminoVaultFarms.length > 0) {
    const vaults = params.kaminoVaultFarms.map((v) => v.vaultName).join(', ');
    notes.push(
      `Kamino Earn vault farm stake(s) found (${vaults}) and left in place. This CLI sweeps wallet balances, not staked Kamino Earn shares.`,
    );
  }
  return notes.length > 0 ? notes.join(' ') : null;
}
