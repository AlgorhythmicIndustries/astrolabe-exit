import { Buffer } from 'node:buffer';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import {
  ASTROLABE_PROGRAM_PROGRAM_ADDRESS,
  PendingAssetKind,
  deriveEscapeConfigPda as deriveSdkEscapeConfigPda,
  deriveSmartAccountPda as deriveSdkSmartAccountPda,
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
  PERMISSION_ESCAPE,
  SETTINGS_DISCRIMINATOR,
  SETTINGS_HEADER_LEN,
  SETTINGS_COMPROMISE_LOCK_OFFSET,
  SETTINGS_SIGNER_LEN,
  TOKEN_PROGRAM_ID,
  activeDestination,
  assertDestinationTokenMatchesActiveDestination,
  assertEd25519EscapeSigner,
  buildCancelOfframpInstruction,
  buildCancelSendInstruction,
  buildExecuteEscapeSolInstruction,
  buildExecuteEscapeTokenInstruction,
  buildSetCompromiseLockInstruction,
  deriveAssociatedTokenAddress,
  deriveEscapeConfig,
  deriveSmartAccount,
  parseAmount,
  parseEscapeConfig,
  parseSettings,
  parseSettingsHeader,
  warnInvalidEscapeSigners,
  writeU64Le,
  type EscapeConfig,
} from '../src/lib.js';

function publicKey(fill: number): PublicKey {
  return new PublicKey(Uint8Array.from({ length: 32 }, () => fill));
}

function settingsFixture(entries: Array<{
  keyType: number;
  identity: PublicKey;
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
    entry.identity.toBuffer().copy(data, offset + 1);
    data[offset + 33] = entry.keySuffix ?? 0;
    data[offset + 34] = entry.permissions;
  });
  return data;
}

function escapeConfigFixture(input: {
  settings?: PublicKey;
  destination?: PublicKey;
  pendingDestination?: PublicKey;
  pendingActivationTs?: bigint;
}): Buffer {
  const data = Buffer.alloc(ESCAPE_CONFIG_LEN);
  data[0] = ESCAPE_CONFIG_DISCRIMINATOR;
  data[1] = 1;
  data[2] = 253;
  (input.settings ?? publicKey(9)).toBuffer().copy(data, 8);
  input.destination?.toBuffer().copy(data, ESCAPE_DESTINATION_OFFSET);
  input.pendingDestination?.toBuffer().copy(data, ESCAPE_PENDING_DESTINATION_OFFSET);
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
    const ed25519 = publicKey(1);
    const passkeyIdentity = publicKey(2);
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
        identity: ed25519.toBase58(),
        permissionsMask: 5,
        canEscape: true,
      },
      {
        keyType: 'secp256r1',
        identity: passkeyIdentity.toBase58(),
        permissionsMask: 2,
        canEscape: false,
      },
    ]);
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
    const signer = publicKey(3);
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
  const active = publicKey(4);
  const pending = publicKey(5);

  it('parses destination@40, pending@72, and signed activation timestamp@104', () => {
    const parsed = parseEscapeConfig(escapeConfigFixture({
      destination: active,
      pendingDestination: pending,
      pendingActivationTs: 1_234_567_890n,
    }));
    expect(parsed.destination?.toBase58()).toBe(active.toBase58());
    expect(parsed.pendingDestination?.toBase58()).toBe(pending.toBase58());
    expect(parsed.pendingActivationTs).toBe(1_234_567_890n);
  });

  it('maps zero addresses to null', () => {
    expect(parseEscapeConfig(escapeConfigFixture({}))).toEqual({
      destination: null,
      pendingDestination: null,
      pendingActivationTs: 0n,
    });
  });

  it('keeps an existing active destination while a change is pending', () => {
    const config = parseEscapeConfig(escapeConfigFixture({
      destination: active,
      pendingDestination: pending,
      pendingActivationTs: 100n,
    }));
    expect(activeDestination(config, 99n).toBase58()).toBe(active.toBase58());
    expect(activeDestination(config, 100n).toBase58()).toBe(active.toBase58());
  });

  it('activates the initial pending destination only at its timestamp', () => {
    const config = parseEscapeConfig(escapeConfigFixture({
      pendingDestination: pending,
      pendingActivationTs: 100n,
    }));
    expect(() => activeDestination(config, 99n))
      .toThrow('Escape destination is not active yet.');
    expect(activeDestination(config, 100n).toBase58()).toBe(pending.toBase58());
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
  });

  it('derives the same EscapeConfig and smart-account PDAs as the SDK', async () => {
    const settings = publicKey(6);
    const generatedProgramId = new PublicKey(ASTROLABE_PROGRAM_PROGRAM_ADDRESS);
    const localEscape = deriveEscapeConfig(settings, generatedProgramId);
    const [sdkEscape] = await deriveSdkEscapeConfigPda(settings.toBase58() as never);
    expect(localEscape.toBase58()).toBe(sdkEscape);

    for (const accountIndex of [0, 1, 255]) {
      const localSmart = deriveSmartAccount(settings, accountIndex, generatedProgramId);
      const sdkSmart = await deriveSdkSmartAccountPda(
        settings.toBase58() as never,
        accountIndex,
      );
      expect([localSmart[0].toBase58(), localSmart[1]]).toEqual(sdkSmart);
    }
  });

  it('accepts an active destination ATA or another token account owned by it', () => {
    const owner = publicKey(7);
    const mint = publicKey(8);
    const config: EscapeConfig = {
      destination: owner,
      pendingDestination: null,
      pendingActivationTs: 0n,
    };
    const ata = deriveAssociatedTokenAddress(owner, mint, TOKEN_PROGRAM_ID);
    expect(() => assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: ata,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: null,
    })).not.toThrow();

    const nonAta = publicKey(10);
    const tokenData = Buffer.alloc(165);
    owner.toBuffer().copy(tokenData, 32);
    expect(() => assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: nonAta,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: tokenData,
    })).not.toThrow();

    publicKey(11).toBuffer().copy(tokenData, 32);
    expect(() => assertDestinationTokenMatchesActiveDestination({
      config,
      destinationToken: nonAta,
      mint,
      tokenProgram: TOKEN_PROGRAM_ID,
      tokenAccountData: tokenData,
    })).toThrow('does not belong to the active escape destination');
  });
});

type OracleAccountMeta = {
  address: string;
  role: number;
};

function localAccountMetas(
  keys: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }>,
): OracleAccountMeta[] {
  return keys.map((key) => ({
    address: key.pubkey.toBase58(),
    role: (key.isWritable ? 1 : 0) | (key.isSigner ? 2 : 0),
  }));
}

function generatedAccountMetas(accounts: readonly unknown[]): OracleAccountMeta[] {
  return (accounts as OracleAccountMeta[])
    .filter((account) => account.address !== ASTROLABE_PROGRAM_PROGRAM_ADDRESS)
    .map(({ address, role }) => ({ address, role }));
}

describe('pending compromise-lock and cancel instruction parity', () => {
  const settings = publicKey(20);
  const smartAccount = publicKey(21);
  const payer = publicKey(22);
  const signer = publicKey(23);
  const pendingTransfer = publicKey(24);
  const rentDestination = publicKey(25);
  const sourceToken = publicKey(26);
  const escrowToken = publicKey(27);
  const mint = publicKey(28);
  const nonce = 99n;
  const payerNoop = {
    address: payer.toBase58(),
    signTransactions: async <T>(transactions: readonly T[]) => transactions,
  };
  const signerNoop = {
    address: signer.toBase58(),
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
      settings: settings.toBase58() as never,
      escapeSigner: signerNoop as never,
      locked: true,
    }, { programAddress: DEFAULT_PROGRAM_ID.toBase58() as never });
    expect(local.programId.toBase58()).toBe(generated.programAddress);
    expect(local.data).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local.keys)).toEqual(generatedAccountMetas(generated.accounts));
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
      settings: settings.toBase58() as never,
      smartAccount: smartAccount.toBase58() as never,
      signer: signerNoop as never,
      pendingTransfer: pendingTransfer.toBase58() as never,
      rentDestination: rentDestination.toBase58() as never,
      sourceToken: sourceToken.toBase58() as never,
      escrowToken: escrowToken.toBase58() as never,
      mint: mint.toBase58() as never,
      nonce,
    }, { programAddress: DEFAULT_PROGRAM_ID.toBase58() as never });
    expect(local.programId.toBase58()).toBe(generated.programAddress);
    expect(local.data).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local.keys)).toEqual(generatedAccountMetas(generated.accounts));
    const mintMeta = local.keys[8];
    expect(mintMeta?.isWritable).toBe(true);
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
      settings: settings.toBase58() as never,
      smartAccount: smartAccount.toBase58() as never,
      signer: signerNoop as never,
      pendingOfframp: pendingTransfer.toBase58() as never,
      rentDestination: rentDestination.toBase58() as never,
      sourceToken: sourceToken.toBase58() as never,
      escrowToken: escrowToken.toBase58() as never,
      mint: mint.toBase58() as never,
      nonce,
    }, { programAddress: DEFAULT_PROGRAM_ID.toBase58() as never });
    expect(local.programId.toBase58()).toBe(generated.programAddress);
    expect(local.data).toEqual(Buffer.from(generated.data));
    expect(localAccountMetas(local.keys)).toEqual(generatedAccountMetas(generated.accounts));
    expect(local.keys[8]?.isWritable).toBe(true);
  });
});

describe('execute-escape instruction parity with generated Codama builders', () => {
  const settings = publicKey(12);
  const escapeConfig = publicKey(13);
  const smartAccount = publicKey(14);
  const escapeSigner = publicKey(15);
  const destination = publicKey(16);
  const sourceToken = publicKey(17);
  const destinationToken = publicKey(18);
  const mint = publicKey(19);
  const accountIndex = 7;
  const accountBump = 249;
  const amount = 0x0102_0304_0506_0708n;
  const noopSigner = {
    address: escapeSigner.toBase58(),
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
      emergencyExitState: SystemProgram.programId,
    });
    const generated = getExecuteEscapeSolInstruction({
      settings: settings.toBase58() as never,
      escapeConfig: escapeConfig.toBase58() as never,
      smartAccount: smartAccount.toBase58() as never,
      escapeSigner: noopSigner as never,
      destination: destination.toBase58() as never,
      systemProgram: SystemProgram.programId.toBase58() as never,
      emergencyExitState: SystemProgram.programId.toBase58() as never,
      accountIndex,
      accountBump,
      lamports: amount,
    }, { programAddress: DEFAULT_PROGRAM_ID.toBase58() as never });

    expect(local.programId.toBase58()).toBe(generated.programAddress);
    expect(local.data).toEqual(Buffer.from(generated.data));
    expect(local.data.toString('hex')).toBe('1b07f90807060504030201');
    expect(localAccountMetas(local.keys)).toEqual(generatedAccountMetas(generated.accounts));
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
      emergencyExitState: SystemProgram.programId,
    });
    const generated = getExecuteEscapeTokenInstruction({
      settings: settings.toBase58() as never,
      escapeConfig: escapeConfig.toBase58() as never,
      smartAccount: smartAccount.toBase58() as never,
      escapeSigner: noopSigner as never,
      sourceTokenAccount: sourceToken.toBase58() as never,
      destinationTokenAccount: destinationToken.toBase58() as never,
      mint: mint.toBase58() as never,
      tokenProgram: TOKEN_PROGRAM_ID.toBase58() as never,
      emergencyExitState: SystemProgram.programId.toBase58() as never,
      accountIndex,
      accountBump,
      amount,
    }, { programAddress: DEFAULT_PROGRAM_ID.toBase58() as never });

    expect(local.programId.toBase58()).toBe(generated.programAddress);
    expect(local.data).toEqual(Buffer.from(generated.data));
    expect(local.data.toString('hex')).toBe('1a07f90807060504030201');
    expect(localAccountMetas(local.keys)).toEqual(generatedAccountMetas(generated.accounts));
  });
});
