import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import {
  AccountRole,
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  isOffCurveAddress,
  verifySignature,
  type Address,
  type Instruction,
  type SignatureBytes,
} from '@solana/kit';
import { keypairFromFile } from '../src/keypair.js';
import { mlDsaKeyFileText, mlDsaSignerFromSeed, mlDsaStatus } from '../src/mlDsa.js';
import { encodeV2Transaction } from '../src/rpc.js';

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i);
const PROGRAM = address('33333333333333333333333333333333333333333333');
const lifetime = { blockhash: '44444444444444444444444444444444444444444444' as never, lastValidBlockHeight: 1n };
const TYPED_SIGNATURE = 1 + 1 + 1312 + 2420;

function sweepLike(signer: string): Instruction {
  return {
    programAddress: PROGRAM,
    accounts: [
      { address: address(signer), role: AccountRole.READONLY_SIGNER },
      { address: address('22222222222222222222222222222222222222222222'), role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.of(21, 0, 254),
  };
}

describe('ML-DSA-44 exit keys', () => {
  it('derives the address in the SIMD authors\' Rust test vector from its seed', async () => {
    // blueshift-gg/solana-sdk ml-dsa-keypair/src/lib.rs at 68650ae: seed 00..1f.
    const signer = await mlDsaSignerFromSeed(SEED);
    expect([signer.address, signer.bump]).toEqual(['ANs5WiVVQwFjf89gEkMyDbSHCfKm2UznpRjMCkhfaRGz', 253]);
    expect(isOffCurveAddress(signer.address)).toBe(true);
  });

  it('encodes a v2 transaction that both keys sign, in message order', async () => {
    const exit = await mlDsaSignerFromSeed(SEED);
    const payer = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(32).fill(9));
    const wire = await encodeV2Transaction({ instructions: [sweepLike(exit.address)], feePayer: payer, signers: [payer, exit], lifetime });
    const message = wire.slice(0, wire.length - TYPED_SIGNATURE - 65);
    expect([message[0], message[1]]).toEqual([130, 2]);

    const ed = wire.slice(message.length, message.length + 65);
    expect(ed[0]).toBe(0);
    expect(await verifySignature(payer.keyPair.publicKey, ed.slice(1) as unknown as SignatureBytes, message)).toBe(true);

    const typed = wire.slice(message.length + 65);
    expect([typed[0], typed[1]]).toEqual([1, 253]);
    const publicKey = typed.slice(2, 2 + 1312);
    expect(publicKey).toEqual(exit.publicKey);
    const signature = typed.slice(2 + 1312);
    const context = new Uint8Array(getAddressEncoder().encode(exit.address));
    expect(ml_dsa44.verify(signature, message, publicKey, { context })).toBe(true);
    // Bound to the address: the same signature without the context is refused.
    expect(ml_dsa44.verify(signature, message, publicKey)).toBe(false);
  });

  it('sets compute and account-data limits, which v2 otherwise takes as zero', async () => {
    const exit = await mlDsaSignerFromSeed(SEED);
    const wire = await encodeV2Transaction({ instructions: [sweepLike(exit.address)], feePayer: exit, signers: [exit], lifetime });
    const view = Buffer.from(wire);
    expect(view.readUInt32LE(4)).toBe(0b1100);
    const configAt = 4 + 4 + 32 + 2 + view[41] * 32;
    expect(view.readUInt32LE(configAt)).toBe(200_000);
    expect(view.readUInt32LE(configAt + 4)).toBe(64 * 1024 * 1024);
  });

  it('matches the message and typed signature Kit\'s experimental v2 build produces', async () => {
    // Made once with @solana/kit 8.7.0-experimental-20261222145545, same inputs.
    const exit = await mlDsaSignerFromSeed(SEED);
    const wire = await encodeV2Transaction({ instructions: [sweepLike(exit.address)], feePayer: exit, signers: [exit], lifetime });
    const unsigned = wire.slice(0, wire.length - 2420);
    expect(createHash('sha256').update(unsigned).digest('hex')).toBe('9fe56d2cfcff46b9d122f7f7a52b282d588758079abcf2fc9ccba514c909b5fe');
  });

  it('refuses to send without the key for a required signer', async () => {
    const exit = await mlDsaSignerFromSeed(SEED);
    const other = await mlDsaSignerFromSeed(new Uint8Array(32).fill(3));
    await expect(encodeV2Transaction({ instructions: [sweepLike(exit.address)], feePayer: other, signers: [other], lifetime }))
      .rejects.toThrow(/Missing the key/);
  });
});

const FEATURE_OWNER = address('Feature111111111111111111111111111111111111');
const GATE = address('txv1aq4pp281K9um3tnPgkfX8UqtFT6wcVW3hNezGLL');
const OTHER_GATE = address('SysvarC1ock11111111111111111111111111111111');
// SIMD-0385's gate as mainnet held it on 2027-01-02.
const ACTIVE = Buffer.from('AYCCphoAAAAA', 'base64');

function network(accounts: Record<string, Uint8Array>, owner = FEATURE_OWNER) {
  return {
    getAccountInfo: async (key: Address) => (accounts[key] ? { data: accounts[key], owner, lamports: 1 } : null),
  };
}

describe('mlDsaStatus', () => {
  const both = [GATE, OTHER_GATE];

  it('is active only once every gate is', async () => {
    expect(await mlDsaStatus(network({ [GATE]: ACTIVE, [OTHER_GATE]: ACTIVE }), both)).toBe('active');
    expect(await mlDsaStatus(network({ [GATE]: ACTIVE }), both)).toBe('inactive');
    expect(await mlDsaStatus(network({ [GATE]: ACTIVE, [OTHER_GATE]: new Uint8Array(9) }), both)).toBe('inactive');
  });

  it('ignores an account the feature program does not own', async () => {
    expect(await mlDsaStatus(network({ [GATE]: ACTIVE }, OTHER_GATE), [GATE])).toBe('inactive');
  });

  it('is unsupported without gates, and passes on a network failure', async () => {
    expect(await mlDsaStatus(network({}), [])).toBe('unsupported');
    const down = { getAccountInfo: async () => { throw new Error('fetch failed'); } };
    await expect(mlDsaStatus(down, [GATE])).rejects.toThrow('fetch failed');
  });
});

describe('ML-DSA-44 key files', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'exit-key-'));
    path = join(dir, 'key.json');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true });
  });

  it('are refused by a build that does not know the feature gates', async () => {
    const { address: key } = await mlDsaSignerFromSeed(SEED);
    writeFileSync(path, mlDsaKeyFileText(SEED, key));
    await expect(keypairFromFile(path, network({}))).rejects.toThrow(/does not support ML-DSA-44/);
  });

  it('load when switched on, and only if the seed gives the address in the file', async () => {
    vi.stubEnv('ASTROLABE_TEST_ML_DSA', '1');
    const { address: key } = await mlDsaSignerFromSeed(SEED);
    writeFileSync(path, mlDsaKeyFileText(SEED, key));
    expect((await keypairFromFile(path, network({}))).address).toBe(key);

    writeFileSync(path, mlDsaKeyFileText(new Uint8Array(32).fill(1), key));
    await expect(keypairFromFile(path, network({}))).rejects.toThrow(/its seed gives/);
    writeFileSync(path, mlDsaKeyFileText(SEED.slice(1), key));
    await expect(keypairFromFile(path, network({}))).rejects.toThrow(/damaged/);
  });
});
