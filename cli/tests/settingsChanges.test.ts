import { Buffer } from 'node:buffer';
import { getAddressDecoder, type Address } from '@solana/kit';
import {
  cancelSettingsChangesInstruction,
  deriveSettingsChangesPda,
  isStagedExitCurrent,
  parseSettingsChanges as parseSdkSettingsChanges,
  type StagedExitChange,
} from '@astrolabe/program-v2-sdk';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROGRAM_ID,
  addressBytes,
  buildCancelSettingsChangesInstruction,
  deriveSettingsChanges,
  fetchSettingsChanges,
  isOvertaken,
  parseSettingsChanges,
  stillWaiting,
} from '../src/lib.js';
import type { ExitRpc } from '../src/rpc.js';
import { settingsChangesData } from './settingsChangesFixture.js';

const key = (fill: number): Address => getAddressDecoder().decode(new Uint8Array(32).fill(fill));
const settings = key(1);
const rentPayer = key(2);

const full = settingsChangesData({
  settings,
  rentPayer,
  signers: [
    { slot: 0, readyAt: 100n, action: 1, keyType: 1, key: 10, mask: 3 },
    { slot: 2, readyAt: 200n, action: 2, keyType: 0, key: 11, mask: 4 },
    { slot: 3, readyAt: 250n, action: 1, keyType: 2, key: 12, mask: 1 },
  ],
  policy: { readyAt: 300n, policy: 1 },
  exit: { readyAt: 400n, recoveryAddress: key(13), configUpdatedAt: 7n, timelockStart: 8n, commitCounter: 9 },
});

describe('waiting settings changes (disc 62)', () => {
  it('reads the account the way the SDK does', () => {
    const ours = parseSettingsChanges(full);
    const sdk = parseSdkSettingsChanges(new Uint8Array(full));
    expect(ours.rentPayer).toBe(sdk.rentPayer);
    expect(ours.changes.map(({ kind, change, readyAt }) => ({ kind, change, readyAt })))
      .toEqual(sdk.changes.map(({ kind, change, readyAt }) => ({ kind, change, readyAt })));
    expect(ours.changes).toMatchObject([
      { kind: 'add-signer', change: 1, keyType: 'passkey', identity: key(10), permissionsMask: 3 },
      { kind: 'remove-signer', change: 4, keyType: 'ed25519', identity: key(11), permissionsMask: 4 },
      { kind: 'add-signer', change: 8, keyType: 'passkey', permissionsMask: 1 },
      { kind: 'signer-policy', change: 16, policy: 1 },
      { kind: 'exit-settings', change: 32, recoveryAddress: key(13) },
    ]);
  });

  it('refuses an account it cannot read instead of reporting nothing', () => {
    expect(() => parseSettingsChanges(full.subarray(1))).toThrow('settings-changes');
    const newer = Buffer.from(full);
    newer[1] = 2;
    expect(() => parseSettingsChanges(newer)).toThrow('settings-changes');
    const unknownAction = Buffer.from(full);
    unknownAction[72 + 8] = 3;
    expect(() => parseSettingsChanges(unknownAction)).toThrow('Unknown signer change 3');
  });

  it('agrees with the SDK on when an exit has overtaken new exit settings', () => {
    const change = parseSettingsChanges(full).changes.find(({ kind }) => kind === 'exit-settings')!;
    const sdk = parseSdkSettingsChanges(new Uint8Array(full)).changes
      .find(({ kind }) => kind === 'exit-settings') as StagedExitChange;
    const same = { configUpdatedAt: 7n, timelockStart: 8n, commitCounter: 9 };
    for (const exit of [same, { ...same, configUpdatedAt: 0n }, { ...same, timelockStart: 0n }, { ...same, commitCounter: 10 }]) {
      expect(isOvertaken(change, exit)).toBe(!isStagedExitCurrent(sdk, exit));
    }
    expect(isOvertaken(change, same)).toBe(false);
  });

  it('builds the same cancel as the SDK', async () => {
    const settingsChanges = await deriveSettingsChanges(settings, DEFAULT_PROGRAM_ID);
    expect(settingsChanges).toBe((await deriveSettingsChangesPda(settings as never))[0]);
    const ours = buildCancelSettingsChangesInstruction({
      programId: DEFAULT_PROGRAM_ID, settings, settingsChanges, escapeSigner: key(3), feePayer: key(4), rentPayer, bits: 37,
    });
    const sdk = await cancelSettingsChangesInstruction({
      settings: settings as never, changes: 37, authority: key(3) as never, feePayer: key(4) as never, rentPayer: rentPayer as never,
    });
    expect(ours.programAddress).toBe(sdk.programAddress);
    expect([...ours.data!]).toEqual([...sdk.data!]);
    expect(ours.accounts).toEqual(sdk.accounts);
    expect(addressBytes(settingsChanges)).toHaveLength(32);
  });

  it('only names a change the person saw, not a later one in the same slot', () => {
    const { changes } = parseSettingsChanges(full);
    expect(stillWaiting(changes, [{ change: 1, readyAt: 100n }, { change: 16, readyAt: 300n }])).toBe(17);
    expect(stillWaiting(changes, [{ change: 1, readyAt: 99n }])).toBe(0);
    expect(stillWaiting(changes, [{ change: 2, readyAt: 100n }])).toBe(0);
  });

  it('reports nothing waiting only when the account is absent', async () => {
    const rpc = (owner: Address | null) => ({
      getAccountInfo: async () => (owner ? { data: new Uint8Array(full), owner, lamports: 1 } : null),
    }) as unknown as Pick<ExitRpc, 'getAccountInfo'>;
    expect(await fetchSettingsChanges(rpc(null), settings, DEFAULT_PROGRAM_ID)).toMatchObject({ rentPayer: null, changes: [] });
    expect((await fetchSettingsChanges(rpc(DEFAULT_PROGRAM_ID), settings, DEFAULT_PROGRAM_ID)).changes).toHaveLength(5);
    expect((await fetchSettingsChanges(rpc(key(9)), settings, DEFAULT_PROGRAM_ID)).changes).toEqual([]);
  });
});
