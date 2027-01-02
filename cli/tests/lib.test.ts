import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AccountRole,
  getAddressDecoder,
  type Address,
  type Instruction,
} from '@solana/kit';
import {
  ASTROLABE_PROGRAM_PROGRAM_ADDRESS,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_TRANSFER_SETTINGS_OFFSET,
  PendingAssetKind,
  decodePendingOfframp as decodeSdkPendingOfframp,
  decodePendingTransfer as decodeSdkPendingTransfer,
  deriveEeRequestPda as deriveSdkEeRequestPda,
  deriveEeStatePda as deriveSdkEmergencyExitStatePda,
  deriveEmailExitConfigPda as deriveSdkEmailExitConfigPda,
  deriveEscapeConfigPda as deriveSdkEscapeConfigPda,
  deriveSmartAccountPda as deriveSdkSmartAccountPda,
  getCancelEmergencyExitInstruction,
  getCancelEscapeDestinationInstruction,
  getEmergencyExitRequestAccountEncoder,
  getEmergencyExitStateAccountEncoder,
  getConfigureEscapeDestinationInstruction,
  getCancelOfframpInstruction,
  getCancelSendInstruction,
  getExecuteEscapeSolInstruction,
  getExecuteEscapeTokenInstruction,
  getSetCompromiseLockInstruction,
} from '@astrolabe/program-v2-sdk';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROGRAM_ID,
  ESCAPE_CONFIG_DISCRIMINATOR,
  ESCAPE_CONFIG_LEN,
  ESCAPE_DESTINATION_OFFSET,
  ESCAPE_PENDING_ACTIVATION_TS_OFFSET,
  ESCAPE_PENDING_DESTINATION_OFFSET,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR as LOCAL_PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_ACCOUNT_SIZE as LOCAL_PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_OFFRAMP_DISCRIMINATOR_B58,
  PENDING_OFFRAMP_SETTINGS_OFFSET as LOCAL_PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR as LOCAL_PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_SIZE as LOCAL_PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_TRANSFER_DISCRIMINATOR_B58,
  PENDING_TRANSFER_SETTINGS_OFFSET as LOCAL_PENDING_TRANSFER_SETTINGS_OFFSET,
  PERMISSION_ESCAPE,
  SETTINGS_DISCRIMINATOR,
  SETTINGS_HEADER_LEN,
  SETTINGS_COMPROMISE_LOCK_OFFSET,
  SETTINGS_SIGNER_LEN,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ID,
  activeDestination,
  addressBytes,
  assertDestinationTokenMatchesActiveDestination,
  assertEd25519EscapeSigner,
  buildCancelEmergencyExitInstruction,
  buildCancelEscapeDestinationInstruction,
  buildCancelOfframpInstruction,
  buildCancelPendingInstruction,
  buildCancelSendInstruction,
  buildConfigureEscapeDestinationInstruction,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  buildSetCompromiseLockInstruction,
  decodePendingOfframp,
  decodePendingTransfer,
  deriveAssociatedTokenAddress,
  deriveEmailExitConfig,
  deriveEmergencyExitRequest,
  deriveEmergencyExitState,
  deriveEscapeConfig,
  deriveSmartAccount,
  fetchOptionalEscapeConfig,
  fetchEmergencyExit,
  fetchSettings,
  parseAccountIndex,
  parseAccountIndices,
  parseAmount,
  parseEmergencyExitRequest,
  parseEmergencyExitState,
  planEmergencyExitCancel,
  parseEscapeConfig,
  parseRentSponsor,
  parseSettings,
  parseSettingsHeader,
  warnInvalidEscapeSigners,
  writeU64Le,
  type EmergencyExitState,
  type EscapeConfig,
} from '../src/lib.js';

describe('pending account memcmp discriminators', () => {
  it('encodes SDK discriminator bytes as the Solana RPC memcmp base58 literals', () => {
    expect(PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR).toBe(7);
    expect(PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR).toBe(8);
    expect(PENDING_TRANSFER_DISCRIMINATOR_B58).toBe('8');
    expect(PENDING_OFFRAMP_DISCRIMINATOR_B58).toBe('9');
  });
});

describe('D9 Option C: SDK is a test-only parity oracle', () => {
  it('does not import @astrolabe/program-v2-sdk from production sources', () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), '../src');
    const offenders = readdirSync(srcDir)
      .filter((name) => name.endsWith('.ts'))
      .filter((name) => /from ['"]@astrolabe\/program-v2-sdk['"]/.test(
        readFileSync(join(srcDir, name), 'utf8'),
      ));
    expect(offenders).toEqual([]);
  });

  it('keeps local pending sizes, discs, and settings offsets equal to the SDK', () => {
    expect(LOCAL_PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR).toBe(PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR);
    expect(LOCAL_PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR).toBe(PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR);
    expect(LOCAL_PENDING_TRANSFER_ACCOUNT_SIZE).toBe(PENDING_TRANSFER_ACCOUNT_SIZE);
    expect(LOCAL_PENDING_OFFRAMP_ACCOUNT_SIZE).toBe(PENDING_OFFRAMP_ACCOUNT_SIZE);
    expect(LOCAL_PENDING_TRANSFER_SETTINGS_OFFSET).toBe(PENDING_TRANSFER_SETTINGS_OFFSET);
    expect(LOCAL_PENDING_OFFRAMP_SETTINGS_OFFSET).toBe(PENDING_OFFRAMP_SETTINGS_OFFSET);
  });

  it('decodes PendingTransfer and PendingOfframp the same way the SDK does', () => {
    const settings = testAddress(1);
    const smart = testAddress(2);
    const mint = testAddress(3);
    const tokenProgram = TOKEN_PROGRAM_ID;
    const source = testAddress(4);
    const escrow = testAddress(5);
    const destination = testAddress(6);
    const feeRecipient = testAddress(7);
    const initiatingSigner = testAddress(8);
    const rentRefund = testAddress(9);

    const send = Buffer.alloc(PENDING_TRANSFER_ACCOUNT_SIZE);
    send[0] = PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR;
    send[1] = 1;
    send[2] = 255;
    send[3] = 0;
    send[4] = PendingAssetKind.Token;
    send[5] = 3;
    send[6] = 1;
    send.writeBigUInt64LE(42n, 8);
    send.writeBigUInt64LE(1_000n, 16);
    send.writeBigUInt64LE(990n, 24);
    send.writeBigUInt64LE(10n, 32);
    send.writeBigUInt64LE(1_010n, 40);
    send.writeBigUInt64LE(1_010n, 48);
    send.writeBigUInt64LE(500n, 56);
    send.writeBigInt64LE(100n, 64);
    send.writeBigInt64LE(200n, 72);
    send.writeBigInt64LE(123n, 80);
    send.writeBigInt64LE(90n, 88);
    send.writeBigUInt64LE(2n, 96);
    send.writeBigUInt64LE(999n, 104);
    send.writeInt32LE(-8, 112);
    Buffer.from(addressBytes(settings)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET);
    Buffer.from(addressBytes(smart)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 32);
    Buffer.from(addressBytes(mint)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 64);
    Buffer.from(addressBytes(tokenProgram)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 96);
    Buffer.from(addressBytes(source)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 128);
    Buffer.from(addressBytes(escrow)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 160);
    Buffer.from(addressBytes(destination)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 192);
    Buffer.from(addressBytes(feeRecipient)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 224);
    send.fill(0xab, PENDING_TRANSFER_SETTINGS_OFFSET + 256, PENDING_TRANSFER_SETTINGS_OFFSET + 288);
    Buffer.from(addressBytes(initiatingSigner)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 288);
    Buffer.from(addressBytes(rentRefund)).copy(send, PENDING_TRANSFER_SETTINGS_OFFSET + 320);

    const localSend = decodePendingTransfer(send);
    const sdkSend = decodeSdkPendingTransfer(send);
    expect(localSend).toEqual(sdkSend);

    const offramp = Buffer.alloc(PENDING_OFFRAMP_ACCOUNT_SIZE);
    offramp[0] = PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR;
    offramp[1] = 1;
    offramp[2] = 254;
    offramp[3] = 0;
    offramp[4] = PendingAssetKind.Sol;
    offramp[5] = 0;
    offramp[6] = 0;
    offramp.writeBigUInt64LE(7n, 8);
    offramp.writeBigUInt64LE(2_000n, 16);
    offramp.writeBigUInt64LE(2_000n, 24);
    offramp.writeBigUInt64LE(0n, 32);
    offramp.writeBigUInt64LE(2_000n, 40);
    offramp.writeBigUInt64LE(2_000n, 48);
    offramp.writeBigUInt64LE(500n, 56);
    offramp.writeBigInt64LE(100n, 64);
    offramp.writeBigInt64LE(200n, 72);
    offramp.writeBigInt64LE(0n, 80);
    offramp.writeBigInt64LE(0n, 88);
    offramp.writeBigUInt64LE(0n, 96);
    offramp.writeBigUInt64LE(0n, 104);
    offramp.writeInt32LE(0, 112);
    Buffer.from(addressBytes(settings)).copy(offramp, PENDING_OFFRAMP_SETTINGS_OFFSET);
    Buffer.from(addressBytes(smart)).copy(offramp, PENDING_OFFRAMP_SETTINGS_OFFSET + 32);
    for (const extra of [64, 96, 128, 160, 192]) {
      Buffer.from(addressBytes(SYSTEM_PROGRAM_ADDRESS)).copy(
        offramp,
        PENDING_OFFRAMP_SETTINGS_OFFSET + extra,
      );
    }
    Buffer.from(addressBytes(initiatingSigner)).copy(offramp, PENDING_OFFRAMP_SETTINGS_OFFSET + 256);
    Buffer.from(addressBytes(rentRefund)).copy(offramp, PENDING_OFFRAMP_SETTINGS_OFFSET + 288);

    const localOfframp = decodePendingOfframp(offramp);
    const sdkOfframp = decodeSdkPendingOfframp(offramp);
    expect(localOfframp).toEqual(sdkOfframp);
  });
});

const addressDecoder = getAddressDecoder();

function testAddress(fill: number): Address {
  return addressDecoder.decode(Uint8Array.from({ length: 32 }, () => fill));
}

function settingsFixture(entries: Array<{
  keyType: number;
  identity: Address;
  keySuffix?: number;
  permissions: number;
}>): Buffer {
  const data = Buffer.alloc(SETTINGS_HEADER_LEN + 4 + entries.length * SETTINGS_SIGNER_LEN);
  data[0] = SETTINGS_DISCRIMINATOR;
  data[1] = 1;
  data[2] = 254;
  data.writeUInt32LE(entries.length, SETTINGS_HEADER_LEN);
  entries.forEach((entry, index) => {
    const offset = SETTINGS_HEADER_LEN + 4 + index * SETTINGS_SIGNER_LEN;
    data[offset] = entry.keyType;
    Buffer.from(addressBytes(entry.identity)).copy(data, offset + 1);
    data[offset + 33] = entry.keySuffix ?? 0;
    data[offset + 34] = entry.permissions;
  });
  return data;
}

function escapeConfigFixture(input: {
  settings?: Address;
  destination?: Address;
  pendingDestination?: Address;
  pendingActivationTs?: bigint;
}): Buffer {
  const data = Buffer.alloc(ESCAPE_CONFIG_LEN);
  data[0] = ESCAPE_CONFIG_DISCRIMINATOR;
  data[1] = 1;
  data[2] = 253;
  Buffer.from(addressBytes(input.settings ?? testAddress(9))).copy(data, 8);
  if (input.destination) {
    Buffer.from(addressBytes(input.destination)).copy(data, ESCAPE_DESTINATION_OFFSET);
  }
  if (input.pendingDestination) {
    Buffer.from(addressBytes(input.pendingDestination)).copy(data, ESCAPE_PENDING_DESTINATION_OFFSET);
  }
  data.writeBigInt64LE(
    input.pendingActivationTs ?? 0n,
    ESCAPE_PENDING_ACTIVATION_TS_OFFSET,
  );
  return data;
}

describe('settings account golden layout', () => {
  it('parses compromise lock and EE configured flags from header byte 5', () => {
    const data = settingsFixture([]);
    data[4] = 1;
    data[SETTINGS_COMPROMISE_LOCK_OFFSET] = 1;
    expect(parseSettingsHeader(data)).toEqual({
      eeConfigured: true,
      compromiseLocked: true,
    });
  });

  it('parses the 24-byte header, 35-byte signer entries, and Escape bit', () => {
    const ed25519 = testAddress(1);
    const passkeyIdentity = testAddress(2);
    const parsed = parseSettings(settingsFixture([
      {
        keyType: 0,
        identity: ed25519,
        permissions: 1 | PERMISSION_ESCAPE,
      },
      {
        keyType: 1,
        identity: passkeyIdentity,
        keySuffix: 0x03,
        permissions: 2,
      },
    ]));

    expect(parsed).toEqual([
      {
        keyType: 'ed25519',
        identity: ed25519,
        permissionsMask: 5,
        canEscape: true,
      },
      {
        keyType: 'secp256r1',
        identity: passkeyIdentity,
        permissionsMask: 2,
        canEscape: false,
      },
    ]);
  });

  it('reads the rent sponsor after the signers, and accounts without one', () => {
    const signer = testAddress(1);
    const older = settingsFixture([{ keyType: 0, identity: signer, permissions: PERMISSION_ESCAPE }]);
    const sponsor = testAddress(7);
    const newer = Buffer.concat([older, Buffer.from(addressBytes(sponsor))]);
    expect(parseRentSponsor(older)).toBeNull();
    expect(parseRentSponsor(newer)).toBe(sponsor);
    expect(parseSettings(newer)).toEqual(parseSettings(older));
    expect(() => parseSettings(newer.subarray(0, -1))).toThrow('Unexpected settings account length');
  });

  it('rejects the wrong discriminator and inconsistent signer count', () => {
    const wrongDiscriminator = settingsFixture([]);
    wrongDiscriminator[0] = 99;
    expect(() => parseSettings(wrongDiscriminator))
      .toThrow('Account is not an Astrolabe settings account.');

    const wrongLength = settingsFixture([]);
    wrongLength.writeUInt32LE(1, SETTINGS_HEADER_LEN);
    expect(() => parseSettings(wrongLength))
      .toThrow(`Unexpected settings account length ${wrongLength.length}; expected 63.`);
  });

  it('enforces Ed25519 Escape signer requirements and invalid passkey warnings', () => {
    const signer = testAddress(3);
    const valid = parseSettings(settingsFixture([
      { keyType: 0, identity: signer, permissions: PERMISSION_ESCAPE },
    ]));
    expect(() => assertEd25519EscapeSigner(valid, signer)).not.toThrow();
    expect(() => warnInvalidEscapeSigners(valid)).not.toThrow();

    const passkey = parseSettings(settingsFixture([
      { keyType: 1, identity: signer, permissions: PERMISSION_ESCAPE },
    ]));
    expect(() => assertEd25519EscapeSigner(passkey, signer))
      .toThrow('Escape permission requires an Ed25519 signer.');
    expect(() => warnInvalidEscapeSigners(passkey))
      .toThrow('Invalid on-chain configuration');
  });
});

describe('EscapeConfig golden layout and destination resolution', () => {
  const active = testAddress(4);
  const pending = testAddress(5);

  it('parses destination@40, pending@72, and signed activation timestamp@104', () => {
    const parsed = parseEscapeConfig(escapeConfigFixture({
      destination: active,
      pendingDestination: pending,
      pendingActivationTs: 1_234_567_890n,
    }));
    expect(parsed.destination).toBe(active);
    expect(parsed.pendingDestination).toBe(pending);
    expect(parsed.pendingActivationTs).toBe(1_234_567_890n);
  });

  it('maps zero addresses to null', () => {
    expect(parseEscapeConfig(escapeConfigFixture({}))).toEqual({
      destination: null,
      pendingDestination: null,
      pendingActivationTs: 0n,
    });
  });

  it('keeps the active destination until a pending change matures, then promotes it', () => {
    const config = parseEscapeConfig(escapeConfigFixture({
      destination: active,
      pendingDestination: pending,
      pendingActivationTs: 100n,
    }));
    expect(activeDestination(config, 99n)).toBe(active);
    expect(activeDestination(config, 100n)).toBe(pending);
  });

  it('activates the initial pending destination only at its timestamp', () => {
    const config = parseEscapeConfig(escapeConfigFixture({
      pendingDestination: pending,
      pendingActivationTs: 100n,
    }));
    expect(() => activeDestination(config, 99n))
      .toThrow('Escape destination is not active yet.');
    expect(activeDestination(config, 100n)).toBe(pending);
  });

  it('rejects malformed length and discriminator', () => {
    expect(() => parseEscapeConfig(Buffer.alloc(ESCAPE_CONFIG_LEN - 1)))
      .toThrow('Account is not an Astrolabe escape config account.');
    const wrongDiscriminator = escapeConfigFixture({});
    wrongDiscriminator[0] = 7;
    expect(() => parseEscapeConfig(wrongDiscriminator))
      .toThrow('Account is not an Astrolabe escape config account.');
  });
});

describe('amounts, ATA checks, and PDA derivation', () => {
  it('encodes u64 little-endian and rejects out-of-range values', () => {
    expect(writeU64Le(0x0102_0304_0506_0708n).toString('hex')).toBe('0807060504030201');
    expect(() => writeU64Le(-1n)).toThrow('u64 out of range');
    expect(() => writeU64Le(0x1_0000_0000_0000_0000n)).toThrow('u64 out of range');
    expect(parseAmount(undefined)).toBe(0n);
    expect(parseAmount('all')).toBe(0n);
    expect(parseAmount('42')).toBe(42n);
    expect(() => parseAmount('0')).toThrow('greater than 0');
    expect(() => parseAmount('-1')).toThrow('greater than 0');
  });

  it('parses comma-separated account indices from 0 to 255', () => {
    expect(parseAccountIndices('1,2,3')).toEqual([1, 2, 3]);
    expect(parseAccountIndices('1, 2, 3')).toEqual([1, 2, 3]);
    expect(() => parseAccountIndices('1,foo')).toThrow(
      '--account-indices must be a comma-separated list of integers from 0 to 255.',
    );
    expect(() => parseAccountIndices('256')).toThrow(
      '--account-indices must be a comma-separated list of integers from 0 to 255.',
    );
  });

  it('defaults to the mainnet program id and derives the same EscapeConfig and smart-account PDAs as the SDK', async () => {
    const MAINNET_PROGRAM_ID = 'ASTRoLc9Vu5CuWtmXLyeB2ndbBeWy5TX13zfwWwnhcR9';
    expect(DEFAULT_PROGRAM_ID).toBe(MAINNET_PROGRAM_ID);
    expect(ASTROLABE_PROGRAM_PROGRAM_ADDRESS).toBe(MAINNET_PROGRAM_ID);

    const settings = testAddress(6);
    const generatedProgramId = ASTROLABE_PROGRAM_PROGRAM_ADDRESS;
    const localEscape = await deriveEscapeConfig(settings, generatedProgramId);
    const [sdkEscape] = await deriveSdkEscapeConfigPda(settings as never);
    expect(localEscape).toBe(sdkEscape);

    for (const accountIndex of [0, 1, 255]) {
      const localSmart = await deriveSmartAccount(settings, accountIndex, generatedProgramId);
      const sdkSmart = await deriveSdkSmartAccountPda(settings as never, accountIndex);
      expect([localSmart[0], localSmart[1]]).toEqual(sdkSmart);
    }
  });

  it('accepts an active destination ATA or another token account owned by it', async () => {
    const owner = testAddress(7);
    const mint = testAddress(8);
    const config: EscapeConfig = {
      destination: owner,
      pendingDestination: null,
      pendingActivationTs: 0n,
    };
    const ata = await deriveAssociatedTokenAddress(owner, mint, TOKEN_PROGRAM_ID);
    await expect(assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: ata,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: null,
    })).resolves.toBeUndefined();

    const nonAta = testAddress(10);
    const tokenData = Buffer.alloc(165);
    Buffer.from(addressBytes(owner)).copy(tokenData, 32);
    await expect(assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: nonAta,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: tokenData,
    })).resolves.toBeUndefined();

    Buffer.from(addressBytes(testAddress(11))).copy(tokenData, 32);
    await expect(assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: nonAta,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: tokenData,
    })).rejects.toThrow('does not belong to the active escape destination');
  });
});

type OracleAccountMeta = {
  address: string;
  role: number;
};

function localAccountMetas(instruction: Instruction): OracleAccountMeta[] {
  return (instruction.accounts ?? []).map((account) => ({
    address: account.address,
    role: account.role,
  }));
}

function generatedAccountMetas(accounts: readonly unknown[]): OracleAccountMeta[] {
  // Codama fills omitted optional accounts with the instruction program id.
  // That id is the SDK default on mainnet and DEFAULT_PROGRAM_ID in these tests.
  return (accounts as OracleAccountMeta[])
    .filter((account) =>
      account.address !== ASTROLABE_PROGRAM_PROGRAM_ADDRESS
      && account.address !== DEFAULT_PROGRAM_ID)
    .map(({ address, role }) => ({ address, role }));
}

describe('pending compromise-lock and cancel instruction parity', () => {
  const settings = testAddress(20);
  const smartAccount = testAddress(21);
  const payer = testAddress(22);
  const signer = testAddress(23);
  const pendingTransfer = testAddress(24);
  const rentDestination = testAddress(25);
  const sourceToken = testAddress(26);
  const escrowToken = testAddress(27);
  const mint = testAddress(28);
  const nonce = 99n;
  const payerNoop = {
    address: payer,
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  };
  const signerNoop = {
    address: signer,
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  };

  it('matches SetCompromiseLock from the SDK', () => {
    const local = buildSetCompromiseLockInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeSigner: signer,
      locked: true,
    });
    const generated = getSetCompromiseLockInstruction({
      settings: settings as never,
      escapeSigner: signerNoop as never,
      locked: true,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });
    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(generated.accounts));
  });

  it('matches CancelEscapeDestination signed by the Escape key from the SDK', () => {
    const escapeConfig = testAddress(29);
    const local = buildCancelEscapeDestinationInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      escapeSigner: signer,
    });
    const generated = getCancelEscapeDestinationInstruction({
      settings: settings as never,
      escapeConfig: escapeConfig as never,
      authority: signerNoop as never,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });
    // Omitted optional accounts (EE state, passkey sysvars) are program-address placeholders.
    const generatedRequired = generatedAccountMetas(generated.accounts)
      .filter((account) => account.address !== DEFAULT_PROGRAM_ID);
    expect(generated.accounts).toHaveLength(generatedRequired.length + 3);
    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local)).toEqual(generatedRequired);
  });

  it('matches CancelSend token path with writable mint from the SDK', () => {
    const local = buildCancelSendInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      smartAccount,
      payer,
      signer,
      pendingTransfer,
      rentDestination,
      sourceToken,
      escrowToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      nonce,
      assetKind: PendingAssetKind.Token,
    });
    const generated = getCancelSendInstruction({
      payer: payerNoop as never,
      settings: settings as never,
      smartAccount: smartAccount as never,
      signer: signerNoop as never,
      pendingTransfer: pendingTransfer as never,
      rentDestination: rentDestination as never,
      sourceToken: sourceToken as never,
      escrowToken: escrowToken as never,
      mint: mint as never,
      nonce,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });
    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(generated.accounts));
    expect(local.accounts?.[8]?.role).toBe(AccountRole.WRITABLE);
  });

  it('matches CancelOfframp token path with writable mint from the SDK', () => {
    const local = buildCancelOfframpInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      smartAccount,
      payer,
      signer,
      pendingOfframp: pendingTransfer,
      rentDestination,
      sourceToken,
      escrowToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      nonce,
      assetKind: PendingAssetKind.Token,
    });
    const generated = getCancelOfframpInstruction({
      payer: payerNoop as never,
      settings: settings as never,
      smartAccount: smartAccount as never,
      signer: signerNoop as never,
      pendingOfframp: pendingTransfer as never,
      rentDestination: rentDestination as never,
      sourceToken: sourceToken as never,
      escrowToken: escrowToken as never,
      mint: mint as never,
      nonce,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });
    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(generated.accounts));
    expect(local.accounts?.[8]?.role).toBe(AccountRole.WRITABLE);
  });

  it('encodes a bare nonce cancel whatever reserve the pending holds', () => {
    const base = {
      programId: DEFAULT_PROGRAM_ID,
      settings,
      smartAccount,
      payer,
      signer,
      pendingTransfer,
      rentDestination,
      sourceToken,
      escrowToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      nonce,
      assetKind: PendingAssetKind.Token,
    };
    const data = Buffer.from(buildCancelSendInstruction(base).data ?? []);
    expect(data).toHaveLength(9);
    expect(data.readBigUInt64LE(1)).toBe(nonce);
  });

  it('replaces token slots with SystemProgram for PendingAssetKind.Sol send and offramp cancels', () => {
    const account = {
      assetKind: PendingAssetKind.Sol,
      nonce,
      rentRefundDestination: rentDestination,
      sourceTokenAccount: sourceToken,
      escrowTokenAccount: escrowToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
    };
    for (const kind of ['send', 'offramp'] as const) {
      const built = buildCancelPendingInstruction({
        kind,
        programId: DEFAULT_PROGRAM_ID,
        settings,
        smartAccount,
        payer,
        signer,
        pending: pendingTransfer,
        account,
      });
      const accounts = built.accounts ?? [];
      expect(accounts[2]?.address).toBe(smartAccount);
      expect(accounts[2]?.role).toBe(AccountRole.WRITABLE);
      expect(accounts[6]?.address).toBe(SYSTEM_PROGRAM_ADDRESS);
      expect(accounts[7]?.address).toBe(SYSTEM_PROGRAM_ADDRESS);
      expect(accounts[8]?.address).toBe(SYSTEM_PROGRAM_ADDRESS);
      expect(accounts[8]?.role).toBe(AccountRole.READONLY);
      expect(accounts[9]?.address).toBe(SYSTEM_PROGRAM_ADDRESS);
      expect(Buffer.from(built.data ?? [])[0]).toBe(kind === 'send' ? 30 : 33);
    }
  });
});

describe('execute-escape instruction parity with generated Codama builders', () => {
  const settings = testAddress(12);
  const escapeConfig = testAddress(13);
  const smartAccount = testAddress(14);
  const escapeSigner = testAddress(15);
  const destination = testAddress(16);
  const sourceToken = testAddress(17);
  const destinationToken = testAddress(18);
  const mint = testAddress(19);
  const accountIndex = 7;
  const accountBump = 249;
  const amount = 0x0102_0304_0506_0708n;
  const noopSigner = {
    address: escapeSigner,
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  };

  it('matches ExecuteEscapeSol data and account metas from the SDK', () => {
    const local = buildExecuteEscapeSolInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner,
      destination,
      accountIndex,
      accountBump,
      lamports: amount,
      emergencyExitState: SYSTEM_PROGRAM_ADDRESS,
    });
    const generated = getExecuteEscapeSolInstruction({
      settings: settings as never,
      escapeConfig: escapeConfig as never,
      smartAccount: smartAccount as never,
      escapeSigner: noopSigner as never,
      destination: destination as never,
      systemProgram: SYSTEM_PROGRAM_ADDRESS as never,
      emergencyExitState: SYSTEM_PROGRAM_ADDRESS as never,
      accountIndex,
      accountBump,
      lamports: amount,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });

    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(Buffer.from(local.data ?? []).toString('hex')).toBe('1b07f90807060504030201');
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(generated.accounts));
  });

  it('matches ExecuteEscapeToken data and account metas from the SDK', () => {
    const local = buildExecuteEscapeTokenInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner,
      sourceToken,
      destinationToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      accountIndex,
      accountBump,
      amount,
      emergencyExitState: SYSTEM_PROGRAM_ADDRESS,
    });
    const generated = getExecuteEscapeTokenInstruction({
      settings: settings as never,
      escapeConfig: escapeConfig as never,
      smartAccount: smartAccount as never,
      escapeSigner: noopSigner as never,
      sourceTokenAccount: sourceToken as never,
      destinationTokenAccount: destinationToken as never,
      mint: mint as never,
      tokenProgram: TOKEN_PROGRAM_ID as never,
      emergencyExitState: SYSTEM_PROGRAM_ADDRESS as never,
      accountIndex,
      accountBump,
      amount,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });

    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(Buffer.from(local.data ?? []).toString('hex')).toBe('1a07f90807060504030201');
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(generated.accounts));
    expect(local.accounts?.[2]?.role).toBe(AccountRole.READONLY);
  });

  it('marks smartAccount writable when ExecuteEscapeToken requests reclaimRent', () => {
    const base = {
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner,
      sourceToken,
      destinationToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      accountIndex,
      accountBump,
      amount,
      emergencyExitState: SYSTEM_PROGRAM_ADDRESS,
    };
    const withoutReclaim = buildExecuteEscapeTokenInstruction(base);
    const withReclaim = buildExecuteEscapeTokenInstruction({ ...base, reclaimRent: true });
    expect(withoutReclaim.accounts?.[2]?.role).toBe(AccountRole.READONLY);
    expect(withReclaim.accounts?.[2]?.role).toBe(AccountRole.WRITABLE);
    expect(Buffer.from(withReclaim.data ?? [])).toEqual(Buffer.from(withoutReclaim.data ?? []));
    expect(
      withReclaim.accounts?.map((a, idx) => (idx === 2 ? { ...a, role: AccountRole.READONLY } : a)),
    ).toEqual(withoutReclaim.accounts);
  });

  it('lists the rent sponsor only when a classic account can be closed', () => {
    const base = {
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      smartAccount,
      escapeSigner,
      sourceToken,
      destinationToken,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      accountIndex,
      accountBump,
      amount,
      reclaimRent: true,
    };
    const rentSponsor = testAddress(77);
    const older = buildExecuteEscapeTokenInstruction({ ...base, rentSponsor: null });
    const newer = buildExecuteEscapeTokenInstruction({ ...base, rentSponsor });
    expect(newer.accounts).toEqual([
      ...(older.accounts ?? []),
      { address: rentSponsor, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ]);
    expect(
      buildExecuteEscapeTokenInstruction({
        ...base,
        rentSponsor,
        tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' as Address,
      }).accounts,
    ).toHaveLength(9);
  });
});

describe('configure escape destination parity', () => {
  const settings = testAddress(40);
  const escapeConfig = testAddress(41);
  const admin = testAddress(42);
  const feePayer = testAddress(43);
  const destination = testAddress(44);
  const eeState = testAddress(45);
  const noopSigner = (address: Address) => ({
    address,
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  });
  const generated = (emergencyExitState?: Address) => getConfigureEscapeDestinationInstruction({
    settings: settings as never,
    escapeConfig: escapeConfig as never,
    admin: noopSigner(admin) as never,
    feePayer: noopSigner(feePayer) as never,
    emergencyExitState: emergencyExitState as never,
    destination: addressBytes(destination),
  }, { programAddress: DEFAULT_PROGRAM_ID as never });

  it('matches the SDK without an EE slot', () => {
    const local = buildConfigureEscapeDestinationInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      admin,
      feePayer,
      destination,
    });
    const sdk = generated();
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(sdk.data));
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(sdk.accounts));
  });

  it('matches the SDK with the EE state at account 6', () => {
    const local = buildConfigureEscapeDestinationInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      escapeConfig,
      admin,
      feePayer,
      destination,
      emergencyExitState: eeState,
    });
    const sdk = generated(eeState);
    expect(localAccountMetas(local)[6]).toEqual({ address: eeState, role: AccountRole.READONLY });
    expect(localAccountMetas(local)).toEqual(generatedAccountMetas(sdk.accounts));
  });
});

describe('Kamino obligation discovery (D136)', () => {
  it('derives the same obligation PDAs as the SDK across every listed market', async () => {
    const sdk = await import('@astrolabe/program-v2-sdk');
    const localLib = await import('../src/lib.js');
    const smartAccount = testAddress(77);

    expect(localLib.KAMINO_LEND_MARKETS.map((m) => m.market)).toEqual(
      sdk.EE_GUARD_KAMINO_MARKETS,
    );
    for (const listing of localLib.KAMINO_LEND_MARKETS) {
      const localPda = await localLib.deriveKaminoObligation(smartAccount, listing.market);
      const sdkPda = await sdk.deriveKaminoObligation(smartAccount, listing.market as never);
      expect(localPda).toBe(sdkPda);
    }
  });

  it('reports discovered Kamino obligations and combines stranded venue guidance', async () => {
    const localLib = await import('../src/lib.js');
    const smartAccount = testAddress(78);
    const mainObligation = await localLib.deriveKaminoObligation(
      smartAccount,
      localLib.KAMINO_LEND_MARKETS[0].market,
    );
    const found = await localLib.discoverKaminoObligations(
      {
        getAccountInfo: async (target) =>
          target === mainObligation ? { lamports: 1000n, data: new Uint8Array([1, 2, 3]) } : null,
      },
      smartAccount,
    );
    expect(found).toEqual([
      {
        marketName: 'Main Market',
        market: localLib.KAMINO_LEND_MARKETS[0].market,
        obligation: mainObligation,
      },
    ]);
    expect(
      localLib.describeStrandedVenues({ hasPhoenix: false, kaminoObligations: found }),
    ).toContain('Main Market');
    expect(
      localLib.describeStrandedVenues({ hasPhoenix: true, kaminoObligations: found }),
    ).toContain('Phoenix');
    expect(
      localLib.describeStrandedVenues({ hasPhoenix: false, kaminoObligations: [] }),
    ).toBeNull();
  });
});

describe('D230: EscapeConfig decoupling and --account-index validation', () => {
  it('loads settings without requiring EscapeConfig and returns null for absent EscapeConfig', async () => {
    const settings = testAddress(81);
    const escapeKey = testAddress(82);
    const rawSettings = Buffer.alloc(SETTINGS_HEADER_LEN + 4 + SETTINGS_SIGNER_LEN);
    rawSettings[0] = SETTINGS_DISCRIMINATOR;
    rawSettings[1] = 1;
    rawSettings.writeUInt32LE(1, SETTINGS_HEADER_LEN);
    rawSettings[SETTINGS_HEADER_LEN + 4] = 0; // Ed25519
    Buffer.from(addressBytes(escapeKey)).copy(rawSettings, SETTINGS_HEADER_LEN + 5);
    rawSettings[SETTINGS_HEADER_LEN + 4 + 34] = PERMISSION_ESCAPE;

    const mockRpc = {
      getAccountInfo: async (target: Address) =>
        target === settings ? { lamports: 1_000_000n, data: rawSettings } : null,
    };

    const { signers, header } = await fetchSettings(mockRpc, settings);
    expect(signers).toHaveLength(1);
    expect(signers[0].identity).toBe(escapeKey);
    expect(signers[0].canEscape).toBe(true);
    expect(header).toEqual({ compromiseLocked: false, eeConfigured: false });

    const optionalEscape = await fetchOptionalEscapeConfig(mockRpc, settings, DEFAULT_PROGRAM_ID);
    expect(optionalEscape.config).toBeNull();
  });

  it('rejects non-integer, negative, out-of-range, and empty --account-index values', async () => {
    expect(parseAccountIndex('0')).toBe(0);
    expect(parseAccountIndex('255')).toBe(255);
    for (const bad of ['', 'foo', 'NaN', '-1', '256', '1.5', '0,1']) {
      expect(() => parseAccountIndex(bad)).toThrow(/--account-index/);
    }
    expect(() => parseAccountIndices('')).toThrow(/--account-indices/);
    expect(() => parseAccountIndices('0,')).toThrow(/--account-indices/);

    const settings = testAddress(83);
    await expect(deriveSmartAccount(settings, Number.NaN, DEFAULT_PROGRAM_ID)).rejects.toThrow(
      /accountIndex/,
    );
    await expect(deriveSmartAccount(settings, 256, DEFAULT_PROGRAM_ID)).rejects.toThrow(
      /accountIndex/,
    );
    expect(() =>
      buildExecuteEscapeSolInstruction({
        programId: DEFAULT_PROGRAM_ID,
        settings,
        escapeConfig: testAddress(84),
        smartAccount: testAddress(85),
        escapeSigner: testAddress(86),
        destination: testAddress(87),
        accountIndex: Number.NaN,
        accountBump: 255,
        lamports: 1n,
      }),
    ).toThrow(/accountIndex/);
    expect(() =>
      buildExecuteEscapeTokenInstruction({
        programId: DEFAULT_PROGRAM_ID,
        settings,
        escapeConfig: testAddress(84),
        smartAccount: testAddress(85),
        escapeSigner: testAddress(86),
        sourceToken: testAddress(87),
        destinationToken: testAddress(88),
        mint: testAddress(89),
        tokenProgram: TOKEN_PROGRAM_ID,
        accountIndex: -1,
        accountBump: 255,
        amount: 1n,
      }),
    ).toThrow(/accountIndex/);
  });
});

describe('D231: Kamino Earn vault farm discovery parity', () => {
  it('matches EE_GUARD_KAMINO_VAULT_FARMS and derives identical farm user-state PDAs as the SDK', async () => {
    const sdk = await import('@astrolabe/program-v2-sdk');
    const localLib = await import('../src/lib.js');
    const smartAccount = testAddress(91);

    expect(
      localLib.KAMINO_EARN_VAULT_FARMS.map(({ vault, farm }) => ({ vault, farm })),
    ).toEqual(
      sdk.EE_GUARD_KAMINO_VAULT_FARMS.map(({ vault, farm }) => ({ vault, farm })),
    );

    for (const listing of localLib.KAMINO_EARN_VAULT_FARMS) {
      const localPda = await localLib.deriveKaminoFarmUserState(listing.farm, smartAccount);
      const sdkPda = await sdk.deriveKaminoFarmUserState(listing.farm as never, smartAccount);
      expect(localPda).toBe(sdkPda);
    }
  });

  it('reports discovered Kamino Earn vault farm stakes in stranded guidance', async () => {
    const localLib = await import('../src/lib.js');
    const smartAccount = testAddress(92);
    const steakhouse = localLib.KAMINO_EARN_VAULT_FARMS[0];
    const userState = await localLib.deriveKaminoFarmUserState(steakhouse.farm, smartAccount);

    const found = await localLib.discoverKaminoVaultFarms(
      {
        getAccountInfo: async (target) =>
          target === userState ? { lamports: 2_000_000n, data: new Uint8Array([1, 2, 3]) } : null,
      },
      smartAccount,
    );
    expect(found).toEqual([
      {
        vaultName: steakhouse.name,
        vault: steakhouse.vault,
        farm: steakhouse.farm,
        userState,
      },
    ]);
    expect(
      localLib.describeStrandedVenues({
        hasPhoenix: false,
        kaminoObligations: [],
        kaminoVaultFarms: found,
      }),
    ).toContain(steakhouse.name);
  });
});

describe('cancel Emergency Exit (disc 15)', () => {
  const settings = testAddress(40);
  const eeState = testAddress(41);
  const eeRequest = testAddress(42);
  const signer = testAddress(43);
  const requestPayer = testAddress(44);
  const escape = testAddress(45);
  const admin = testAddress(46);
  const passkey = testAddress(47);
  const signerNoop = {
    address: signer,
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  };
  const signers = parseSettings(settingsFixture([
    { keyType: 0, identity: escape, permissions: PERMISSION_ESCAPE },
    { keyType: 0, identity: admin, permissions: 0x03 },
    { keyType: 1, identity: passkey, permissions: 0x03 },
  ]));
  const NOW = 1_700_000_000n;
  const pending: EmergencyExitState = {
    status: 'pending',
    timelockDuration: 259_200,
    timelockStart: NOW - 10n,
    configUpdatedAt: 1_600_000_000n,
    commitCounter: 4,
  };
  const request = { createdAt: NOW - 100n, requestPayer };

  it('matches CancelEmergencyExit signed by an Ed25519 key from the SDK', () => {
    const local = buildCancelEmergencyExitInstruction({
      programId: DEFAULT_PROGRAM_ID,
      settings,
      emergencyExitState: eeState,
      emergencyExitRequest: eeRequest,
      signer,
      requestPayer,
    });
    const generated = getCancelEmergencyExitInstruction({
      settings: settings as never,
      eeState: eeState as never,
      eeRequest: eeRequest as never,
      signer: signerNoop as never,
      requestPayer: requestPayer as never,
    }, { programAddress: DEFAULT_PROGRAM_ID as never });
    // Omitted optional accounts (passkey sysvars, separate fee payer) are program-address placeholders.
    const generatedRequired = generatedAccountMetas(generated.accounts)
      .filter((account) => account.address !== DEFAULT_PROGRAM_ID);
    expect(generated.accounts).toHaveLength(generatedRequired.length + 3);
    expect(local.programAddress).toBe(generated.programAddress);
    expect(Buffer.from(local.data ?? [])).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local)).toEqual(generatedRequired);
  });

  it('derives the same EE state and request PDAs as the SDK', async () => {
    expect(await deriveEmergencyExitState(settings, ASTROLABE_PROGRAM_PROGRAM_ADDRESS))
      .toBe((await deriveSdkEmergencyExitStatePda(settings as never))[0]);
    expect(await deriveEmergencyExitRequest(settings, ASTROLABE_PROGRAM_PROGRAM_ADDRESS))
      .toBe((await deriveSdkEeRequestPda(settings as never))[0]);
  });

  it('reads status, timelock and request payer at the SDK codec offsets', () => {
    const stateBytes = Buffer.from(getEmergencyExitStateAccountEncoder().encode({
      discriminator: 3,
      version: 1,
      bump: 255,
      status: 1,
      exitMode: 0,
      padding: new Uint8Array(3),
      settings,
      recoveryAddress: testAddress(48),
      recoveryEmailHash: new Uint8Array(32).fill(9),
      timelockDuration: 259_200,
      commitCounter: 4,
      timelockStart: 1_700_000_123n,
      offrampMint: testAddress(49),
      configUpdatedAt: 1_600_000_000n,
    }));
    expect(parseEmergencyExitState(stateBytes)).toEqual({
      status: 'pending',
      timelockDuration: 259_200,
      timelockStart: 1_700_000_123n,
      configUpdatedAt: 1_600_000_000n,
      commitCounter: 4,
    });
    const requestBytes = Buffer.from(getEmergencyExitRequestAccountEncoder().encode({
      discriminator: 4,
      version: 1,
      bump: 254,
      padding: new Uint8Array(5),
      settings,
      nonce: new Uint8Array(32).fill(7),
      createdAt: 1_700_000_001n,
      requestPayer,
    }));
    expect(parseEmergencyExitRequest(requestBytes)).toEqual({ createdAt: 1_700_000_001n, requestPayer });
    expect(() => parseEmergencyExitState(requestBytes)).toThrow('not an Astrolabe Emergency Exit state');
    expect(() => parseEmergencyExitRequest(stateBytes)).toThrow('not an Astrolabe Emergency Exit request');
  });

  it('lets any registered Ed25519 key cancel while unlocked, and only Escape while locked (P10-01)', () => {
    const plan = (who: Address, compromiseLocked: boolean) => planEmergencyExitCancel({
      signers, signer: who, compromiseLocked, state: pending, request, nowUnixSeconds: NOW,
    });
    expect(plan(admin, false)).toEqual({ cancelsPendingExit: true, closesRequest: true, endsEmailCodes: false });
    expect(plan(escape, false)).toEqual({ cancelsPendingExit: true, closesRequest: true, endsEmailCodes: false });
    expect(plan(escape, true)).toEqual({ cancelsPendingExit: true, closesRequest: true, endsEmailCodes: false });
    expect(() => plan(admin, true)).toThrow('does not have the Escape permission bit');
    expect(() => plan(passkey, false)).toThrow('Ed25519 keys only');
    expect(() => plan(testAddress(50), false)).toThrow('is not registered');
  });

  it('refuses cancels the program would reject or that would do nothing', () => {
    const plan = (state: EmergencyExitState | null, open: typeof request | null) =>
      planEmergencyExitCancel({
        signers, signer: escape, compromiseLocked: false, state, request: open, nowUnixSeconds: NOW,
      });
    const deadline = pending.timelockStart + BigInt(pending.timelockDuration);
    expect(() => planEmergencyExitCancel({
      signers, signer: escape, compromiseLocked: false, state: pending, request: null,
      nowUnixSeconds: deadline,
    })).toThrow('can no longer be cancelled');
    expect(planEmergencyExitCancel({
      signers, signer: escape, compromiseLocked: false, state: pending, request: null,
      nowUnixSeconds: deadline - 1n,
    })).toEqual({ cancelsPendingExit: true, closesRequest: false, endsEmailCodes: false });
    expect(() => plan({ ...pending, status: 'active' }, null)).toThrow('already Active');
    expect(() => plan(null, null)).toThrow('not configured');
    expect(() => plan({ ...pending, status: 'inactive', timelockStart: 0n }, null))
      .toThrow('nothing to cancel');
    expect(plan({ ...pending, status: 'completed' }, request))
      .toEqual({ cancelsPendingExit: false, closesRequest: true, endsEmailCodes: false });
  });

  it('cancels with nothing pending when an emailed code could be open (P15-01)', () => {
    const plan = (state: EmergencyExitState | null, compromiseLocked = false, signer = escape) =>
      planEmergencyExitCancel({
        signers, signer, compromiseLocked, state, request: null, emailExitSetUp: true, nowUnixSeconds: NOW,
      });
    const endsCodes = { cancelsPendingExit: false, closesRequest: false, endsEmailCodes: true };
    expect(plan({ ...pending, status: 'inactive', timelockStart: 0n })).toEqual(endsCodes);
    expect(plan({ ...pending, status: 'completed' })).toEqual(endsCodes);
    expect(plan(pending)).toEqual({ ...endsCodes, cancelsPendingExit: true });
    expect(() => plan({ ...pending, status: 'active' })).toThrow('already Active');
    expect(() => plan({ ...pending, status: 'inactive' }, true, admin)).toThrow('Escape permission bit');
  });

  it('sees whether exit by email is set up', async () => {
    const settings = testAddress(60);
    const config = await deriveEmailExitConfig(settings);
    expect((await deriveSdkEmailExitConfigPda(settings))[0]).toBe(config);
    const rpc = (owned: boolean) => ({
      getAccountInfo: async (key: Address) => (owned && key === config
        ? { data: new Uint8Array(144), lamports: 1n, owner: DEFAULT_PROGRAM_ID, executable: false }
        : null),
    }) as unknown as Parameters<typeof fetchEmergencyExit>[0];
    expect((await fetchEmergencyExit(rpc(true), settings, DEFAULT_PROGRAM_ID)).emailExitSetUp).toBe(true);
    expect((await fetchEmergencyExit(rpc(false), settings, DEFAULT_PROGRAM_ID)).emailExitSetUp).toBe(false);
  });
});
