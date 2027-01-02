import {
  AccountRole,
  type Address,
  type Instruction,
  type ProgramDerivedAddress,
} from '@solana/kit';
import { Buffer } from 'node:buffer';
import {
  addressBytes,
  addressFromBytes,
  assertValidAccountIndex,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  DEFAULT_PROGRAM_ID,
  derivePda,
  DISCRIMINATOR_CANCEL_EMERGENCY_EXIT,
  DISCRIMINATOR_CANCEL_ESCAPE_DESTINATION,
  DISCRIMINATOR_CONFIGURE_ESCAPE_DESTINATION,
  DISCRIMINATOR_EXECUTE_ESCAPE_SOL,
  DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN,
  DISCRIMINATOR_SET_COMPROMISE_LOCK,
  EE_REQUEST_CREATED_AT_OFFSET,
  EE_REQUEST_PAYER_OFFSET,
  EE_STATE_COMMIT_COUNTER_OFFSET,
  EE_STATE_CONFIG_UPDATED_AT_OFFSET,
  EE_STATE_STATUS_OFFSET,
  EE_STATE_TIMELOCK_DURATION_OFFSET,
  EE_STATE_TIMELOCK_START_OFFSET,
  EE_STATUS,
  EMERGENCY_EXIT_REQUEST_DISCRIMINATOR,
  EMERGENCY_EXIT_REQUEST_LEN,
  EMERGENCY_EXIT_STATE_DISCRIMINATOR,
  EMERGENCY_EXIT_STATE_LEN,
  ESCAPE_CONFIG_DISCRIMINATOR,
  ESCAPE_CONFIG_LEN,
  ESCAPE_DESTINATION_OFFSET,
  ESCAPE_PENDING_ACTIVATION_TS_OFFSET,
  ESCAPE_PENDING_DESTINATION_OFFSET,
  ix,
  meta,
  PERMISSION_ESCAPE,
  RENT_SYSVAR_ADDRESS,
  SEED_EMAIL_EXIT,
  SEED_EMERGENCY_EXIT,
  SEED_EMERGENCY_EXIT_REQUEST,
  SEED_ESCAPE_CONFIG,
  SEED_PREFIX,
  SEED_SMART_ACCOUNT,
  SETTINGS_COMPROMISE_LOCK_OFFSET,
  SETTINGS_DISCRIMINATOR,
  SETTINGS_HEADER_LEN,
  SETTINGS_RENT_SPONSOR_LEN,
  SETTINGS_SIGNER_LEN,
  SYSTEM_PROGRAM_ADDRESS,
  TOKEN_ACCOUNT_OWNER_OFFSET,
  TOKEN_PROGRAM_ID,
  writeU64Le,
} from './constants.js';
import type { ExitRpc } from './rpc.js';

export * from './constants.js';
export {
  decodePendingOfframp,
  decodePendingTransfer,
  PENDING_OFFRAMP_ACCOUNT_DISCRIMINATOR,
  PENDING_OFFRAMP_ACCOUNT_SIZE,
  PENDING_OFFRAMP_SETTINGS_OFFSET,
  PENDING_TRANSFER_ACCOUNT_DISCRIMINATOR,
  PENDING_TRANSFER_ACCOUNT_SIZE,
  PENDING_TRANSFER_SETTINGS_OFFSET,
  PendingAssetKind,
} from './pending.js';
export * from './pendingActivity.js';
export * from './settingsChanges.js';
export * from './venues.js';

export type SettingsSigner = {
  keyType: 'ed25519' | 'secp256r1' | `unknown-${number}`;
  identity: string;
  permissionsMask: number;
  canEscape: boolean;
};

export type EscapeConfig = {
  destination: Address | null;
  pendingDestination: Address | null;
  pendingActivationTs: bigint;
};

export function parseSettingsHeader(data: Buffer): { compromiseLocked: boolean; eeConfigured: boolean } {
  if (data.length < SETTINGS_HEADER_LEN || data[0] !== SETTINGS_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe settings account.');
  }
  return {
    eeConfigured: data[4] !== 0,
    compromiseLocked: data[SETTINGS_COMPROMISE_LOCK_OFFSET] !== 0,
  };
}

export async function fetchSettings(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
): Promise<{
  signers: SettingsSigner[];
  header: { compromiseLocked: boolean; eeConfigured: boolean };
  rentSponsor: Address | null;
}> {
  const settingsAccount = await connection.getAccountInfo(settings);
  if (!settingsAccount) {
    throw new Error(`Settings account not found: ${settings}`);
  }
  const raw = Buffer.from(settingsAccount.data);
  return {
    signers: parseSettings(raw),
    header: parseSettingsHeader(raw),
    rentSponsor: parseRentSponsor(raw),
  };
}

export async function fetchOptionalEscapeConfig(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
  programId: Address,
): Promise<{
  escapeConfig: Address;
  config: EscapeConfig | null;
}> {
  const escapeConfig = await deriveEscapeConfig(settings, programId);
  const escapeConfigAccount = await connection.getAccountInfo(escapeConfig);
  return {
    escapeConfig,
    config: escapeConfigAccount ? parseEscapeConfig(Buffer.from(escapeConfigAccount.data)) : null,
  };
}

export function buildSetCompromiseLockInstruction(params: {
  programId: Address;
  settings: Address;
  escapeSigner: Address;
  locked: boolean;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
    ],
    Buffer.from([DISCRIMINATOR_SET_COMPROMISE_LOCK, params.locked ? 1 : 0]),
  );
}

/**
 * CancelEscapeDestination signed by the Escape key. While compromise-locked
 * this also cancels a pending destination whose delay has elapsed, as long as
 * no sweep has promoted it. The Escape path skips the EE freeze guard, so no
 * EE state account is passed.
 */
export function buildCancelEscapeDestinationInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  escapeSigner: Address;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
    ],
    Buffer.from([DISCRIMINATOR_CANCEL_ESCAPE_DESTINATION]),
  );
}

/** End of the signer list. Accounts created since the program recorded it have a rent sponsor after it. */
function settingsSignersEnd(data: Buffer): number {
  if (data.length < SETTINGS_HEADER_LEN + 4 || data[0] !== SETTINGS_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe settings account.');
  }
  const signerCount = data.readUInt32LE(SETTINGS_HEADER_LEN);
  const end = SETTINGS_HEADER_LEN + 4 + signerCount * SETTINGS_SIGNER_LEN;
  if (data.length !== end && data.length !== end + SETTINGS_RENT_SPONSOR_LEN) {
    throw new Error(`Unexpected settings account length ${data.length}; expected ${end}.`);
  }
  return end;
}

/**
 * The wallet that paid for the account's creation. Closing a swept token
 * account pays it the rent, so the sweep must list it. Older accounts have none.
 */
export function parseRentSponsor(data: Buffer): Address | null {
  const end = settingsSignersEnd(data);
  return data.length === end ? null : addressFromBytes(data.subarray(end));
}

export function parseSettings(data: Buffer): SettingsSigner[] {
  const end = settingsSignersEnd(data);
  const signers: SettingsSigner[] = [];
  let offset = SETTINGS_HEADER_LEN + 4;
  while (offset < end) {
    const keyType = data[offset];
    const key = data.subarray(offset + 1, offset + 34);
    const permissionsMask = data[offset + 34];
    signers.push({
      keyType: keyType === 0 ? 'ed25519' : keyType === 1 ? 'secp256r1' : `unknown-${keyType}`,
      identity: addressFromBytes(key.subarray(0, 32)),
      permissionsMask,
      canEscape: (permissionsMask & PERMISSION_ESCAPE) !== 0,
    });
    offset += SETTINGS_SIGNER_LEN;
  }
  return signers;
}

export function parseEscapeConfig(data: Buffer): EscapeConfig {
  if (data.length !== ESCAPE_CONFIG_LEN || data[0] !== ESCAPE_CONFIG_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe escape config account.');
  }
  const destination = addressFromBytes(
    data.subarray(ESCAPE_DESTINATION_OFFSET, ESCAPE_DESTINATION_OFFSET + 32),
  );
  const pendingDestination = addressFromBytes(
    data.subarray(
      ESCAPE_PENDING_DESTINATION_OFFSET,
      ESCAPE_PENDING_DESTINATION_OFFSET + 32,
    ),
  );
  return {
    destination: destination === SYSTEM_PROGRAM_ADDRESS ? null : destination,
    pendingDestination: pendingDestination === SYSTEM_PROGRAM_ADDRESS ? null : pendingDestination,
    pendingActivationTs: data.readBigInt64LE(ESCAPE_PENDING_ACTIVATION_TS_OFFSET),
  };
}

/** Mirrors the program's lazy promotion: a matured pending destination replaces the active one. */
export function activeDestination(
  config: EscapeConfig,
  nowUnixSeconds = BigInt(Math.floor(Date.now() / 1000)),
): Address {
  if (config.pendingDestination && config.pendingActivationTs <= nowUnixSeconds) {
    return config.pendingDestination;
  }
  if (config.destination) {
    return config.destination;
  }
  throw new Error('Escape destination is not active yet.');
}

export function assertEd25519EscapeSigner(
  signers: SettingsSigner[],
  escapeSigner: Address,
): void {
  const match = signers.find((signer) => signer.identity === escapeSigner);
  if (!match) {
    throw new Error(
      `Escape signer ${escapeSigner} is not registered on this settings account.`,
    );
  }
  if (match.keyType !== 'ed25519') {
    throw new Error(
      'Escape permission requires an Ed25519 signer. Secp256r1 (passkey) signers cannot use the escape path.',
    );
  }
  if (!match.canEscape) {
    throw new Error(
      `Signer ${escapeSigner} is registered but does not have the Escape permission bit.`,
    );
  }
}

export function warnInvalidEscapeSigners(signers: SettingsSigner[]): void {
  for (const signer of signers) {
    if (signer.keyType === 'secp256r1' && signer.canEscape) {
      throw new Error(
        `Invalid on-chain configuration: Secp256r1 signer ${signer.identity} has Escape permission. `
          + 'Only Ed25519 signers may hold Escape; re-register an Ed25519 escape key via add_signer (disc 10).',
      );
    }
  }
}

export async function deriveAssociatedTokenAddress(
  owner: Address,
  mint: Address,
  tokenProgram: Address,
): Promise<Address> {
  const [ata] = await derivePda(ASSOCIATED_TOKEN_PROGRAM_ID, [
    addressBytes(owner),
    addressBytes(tokenProgram),
    addressBytes(mint),
  ]);
  return ata;
}

export async function assertDestinationTokenMatchesActiveDestination(params: {
  config: EscapeConfig;
  destinationToken: Address;
  mint: Address;
  tokenProgram: Address;
  tokenAccountData: Buffer | null;
}): Promise<void> {
  const activeDest = activeDestination(params.config);
  const expectedAta = await deriveAssociatedTokenAddress(activeDest, params.mint, params.tokenProgram);
  if (params.destinationToken === expectedAta) {
    return;
  }

  if (!params.tokenAccountData) {
    throw new Error(
      `Destination token account ${params.destinationToken} not found. `
        + `Expected ATA for active escape destination ${activeDest}: ${expectedAta}.`,
    );
  }
  if (params.tokenAccountData.length < TOKEN_ACCOUNT_OWNER_OFFSET + 32) {
    throw new Error(
      `Destination ${params.destinationToken} is not a valid SPL token account.`,
    );
  }
  const owner = addressFromBytes(
    params.tokenAccountData.subarray(
      TOKEN_ACCOUNT_OWNER_OFFSET,
      TOKEN_ACCOUNT_OWNER_OFFSET + 32,
    ),
  );
  if (owner !== activeDest) {
    throw new Error(
      'Provided destination token account does not belong to the active escape destination. '
        + `Active destination: ${activeDest}; token account owner: ${owner}; `
        + `expected ATA: ${expectedAta}.`,
    );
  }
}

export async function deriveEscapeConfig(settings: Address, programId: Address): Promise<Address> {
  const [pda] = await derivePda(programId, [
    SEED_PREFIX,
    SEED_ESCAPE_CONFIG,
    addressBytes(settings),
  ]);
  return pda;
}

export async function deriveSmartAccount(
  settings: Address,
  accountIndex: number,
  programId: Address,
): Promise<ProgramDerivedAddress> {
  assertValidAccountIndex(accountIndex);
  return derivePda(programId, [
    SEED_PREFIX,
    addressBytes(settings),
    SEED_SMART_ACCOUNT,
    Buffer.from([accountIndex]),
  ]);
}

export async function deriveEmergencyExitState(
  settings: Address,
  programId: Address = DEFAULT_PROGRAM_ID,
): Promise<Address> {
  const [pda] = await derivePda(programId, [
    SEED_PREFIX,
    SEED_EMERGENCY_EXIT,
    addressBytes(settings),
  ]);
  return pda;
}

/**
 * ConfigureEscapeDestination signed by an Ed25519 Admin. When EE is
 * configured the program requires the EE state at account 6 and refuses the
 * change while an exit is Pending or Active.
 */
export function buildConfigureEscapeDestinationInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  admin: Address;
  feePayer: Address;
  destination: Address;
  emergencyExitState?: Address;
}): Instruction {
  const accounts = [
    meta(params.settings, AccountRole.WRITABLE),
    meta(params.escapeConfig, AccountRole.WRITABLE),
    meta(params.admin, AccountRole.READONLY_SIGNER),
    meta(params.feePayer, AccountRole.WRITABLE_SIGNER),
    meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    meta(RENT_SYSVAR_ADDRESS, AccountRole.READONLY),
  ];
  if (params.emergencyExitState) {
    accounts.push(meta(params.emergencyExitState, AccountRole.READONLY));
  }
  return ix(
    params.programId,
    accounts,
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_CONFIGURE_ESCAPE_DESTINATION]),
      Buffer.from(addressBytes(params.destination)),
    ]),
  );
}

export function buildExecuteEscapeSolInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  smartAccount: Address;
  escapeSigner: Address;
  destination: Address;
  accountIndex: number;
  accountBump: number;
  lamports: bigint;
  emergencyExitState?: Address;
}): Instruction {
  assertValidAccountIndex(params.accountIndex);
  assertValidAccountIndex(params.accountBump, 'accountBump');
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.READONLY),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.smartAccount, AccountRole.WRITABLE),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
      meta(params.destination, AccountRole.WRITABLE),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
      meta(params.emergencyExitState ?? SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_SOL, params.accountIndex, params.accountBump]),
      writeU64Le(params.lamports),
    ]),
  );
}

export function buildExecuteEscapeTokenInstruction(params: {
  programId: Address;
  settings: Address;
  escapeConfig: Address;
  smartAccount: Address;
  escapeSigner: Address;
  sourceToken: Address;
  destinationToken: Address;
  mint: Address;
  tokenProgram: Address;
  accountIndex: number;
  accountBump: number;
  amount: bigint;
  emergencyExitState?: Address;
  /** Mark the smart account writable so a full classic sweep can close the source and return its rent. */
  reclaimRent?: boolean;
  /** {@link parseRentSponsor}: receives the closed source's rent. */
  rentSponsor?: Address | null;
}): Instruction {
  assertValidAccountIndex(params.accountIndex);
  assertValidAccountIndex(params.accountBump, 'accountBump');
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.READONLY),
      meta(params.escapeConfig, AccountRole.WRITABLE),
      meta(params.smartAccount, params.reclaimRent ? AccountRole.WRITABLE : AccountRole.READONLY),
      meta(params.escapeSigner, AccountRole.READONLY_SIGNER),
      meta(params.sourceToken, AccountRole.WRITABLE),
      meta(params.destinationToken, AccountRole.WRITABLE),
      meta(params.mint, AccountRole.READONLY),
      meta(params.tokenProgram, AccountRole.READONLY),
      meta(params.emergencyExitState ?? SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
      ...(params.rentSponsor && params.reclaimRent && params.tokenProgram === TOKEN_PROGRAM_ID
        ? [
            meta(params.rentSponsor, AccountRole.WRITABLE),
            meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
          ]
        : []),
    ],
    Buffer.concat([
      Buffer.from([DISCRIMINATOR_EXECUTE_ESCAPE_TOKEN, params.accountIndex, params.accountBump]),
      writeU64Le(params.amount),
    ]),
  );
}

export type EmergencyExitStatusName = 'inactive' | 'pending' | 'active' | 'completed';

export type EmergencyExitState = {
  status: EmergencyExitStatusName;
  timelockDuration: number;
  /** Unix seconds; 0 when no exit is running. */
  timelockStart: bigint;
  configUpdatedAt: bigint;
  commitCounter: number;
};

export type EmergencyExitRequest = {
  createdAt: bigint;
  /** Wallet that paid the request's rent; a cancel must refund it. */
  requestPayer: Address;
};

const EE_STATUS_NAMES: Record<number, EmergencyExitStatusName> = {
  [EE_STATUS.inactive]: 'inactive',
  [EE_STATUS.pending]: 'pending',
  [EE_STATUS.active]: 'active',
  [EE_STATUS.completed]: 'completed',
};

export function parseEmergencyExitState(data: Buffer): EmergencyExitState {
  if (data.length !== EMERGENCY_EXIT_STATE_LEN || data[0] !== EMERGENCY_EXIT_STATE_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe Emergency Exit state account.');
  }
  const status = EE_STATUS_NAMES[data[EE_STATE_STATUS_OFFSET]];
  if (!status) {
    throw new Error(`Unknown Emergency Exit status ${data[EE_STATE_STATUS_OFFSET]}.`);
  }
  return {
    status,
    timelockDuration: data.readUInt32LE(EE_STATE_TIMELOCK_DURATION_OFFSET),
    timelockStart: data.readBigInt64LE(EE_STATE_TIMELOCK_START_OFFSET),
    configUpdatedAt: data.readBigInt64LE(EE_STATE_CONFIG_UPDATED_AT_OFFSET),
    commitCounter: data.readUInt32LE(EE_STATE_COMMIT_COUNTER_OFFSET),
  };
}

export function parseEmergencyExitRequest(data: Buffer): EmergencyExitRequest {
  if (data.length !== EMERGENCY_EXIT_REQUEST_LEN || data[0] !== EMERGENCY_EXIT_REQUEST_DISCRIMINATOR) {
    throw new Error('Account is not an Astrolabe Emergency Exit request account.');
  }
  return {
    createdAt: data.readBigInt64LE(EE_REQUEST_CREATED_AT_OFFSET),
    requestPayer: addressFromBytes(
      data.subarray(EE_REQUEST_PAYER_OFFSET, EE_REQUEST_PAYER_OFFSET + 32),
    ),
  };
}

export async function deriveEmergencyExitRequest(
  settings: Address,
  programId: Address = DEFAULT_PROGRAM_ID,
): Promise<Address> {
  const [pda] = await derivePda(programId, [
    SEED_PREFIX,
    SEED_EMERGENCY_EXIT_REQUEST,
    addressBytes(settings),
  ]);
  return pda;
}

/** Holds what an exit by email is checked against; it exists once that was set up. */
export async function deriveEmailExitConfig(
  settings: Address,
  programId: Address = DEFAULT_PROGRAM_ID,
): Promise<Address> {
  const [pda] = await derivePda(programId, [SEED_PREFIX, SEED_EMAIL_EXIT, addressBytes(settings)]);
  return pda;
}

/** Unix second at which a Pending exit can no longer be cancelled, or null when none is Pending. */
export function emergencyExitCancelDeadline(state: EmergencyExitState): bigint | null {
  if (state.status !== 'pending' || state.timelockStart <= 0n) return null;
  return state.timelockStart + BigInt(state.timelockDuration);
}

/**
 * Loads the account's Emergency Exit state and open request. `state` is null
 * when the exit was never configured; `request` is null when none is open.
 * `emailExitSetUp` says whether the exit can be started by email.
 */
export async function fetchEmergencyExit(
  connection: Pick<ExitRpc, 'getAccountInfo'>,
  settings: Address,
  programId: Address,
): Promise<{
  emergencyExitState: Address;
  emergencyExitRequest: Address;
  state: EmergencyExitState | null;
  request: EmergencyExitRequest | null;
  emailExitSetUp: boolean;
}> {
  const [emergencyExitState, emergencyExitRequest, emailExitConfig] = await Promise.all([
    deriveEmergencyExitState(settings, programId),
    deriveEmergencyExitRequest(settings, programId),
    deriveEmailExitConfig(settings, programId),
  ]);
  const [stateAccount, requestAccount, emailExitAccount] = await Promise.all([
    connection.getAccountInfo(emergencyExitState),
    connection.getAccountInfo(emergencyExitRequest),
    connection.getAccountInfo(emailExitConfig),
  ]);
  const requestData = requestAccount ? Buffer.from(requestAccount.data) : null;
  return {
    emergencyExitState,
    emergencyExitRequest,
    state: stateAccount ? parseEmergencyExitState(Buffer.from(stateAccount.data)) : null,
    request: requestData && requestData.length > 0 ? parseEmergencyExitRequest(requestData) : null,
    emailExitSetUp: emailExitAccount !== null && emailExitAccount.data.length > 0,
  };
}

/**
 * Checks a CancelEmergencyExit (disc 15) the way the program will, so the CLI
 * refuses up front instead of sending a transaction that fails or does nothing.
 *
 * Any registered Ed25519 signer may cancel. While the account is
 * compromise-locked only an Ed25519 signer with Escape may (pass-10 P10-01).
 * A Pending exit can be cancelled until its timelock ends; on an Inactive or
 * Completed account only an open request is closed. A cancel also ends every
 * emailed exit code that has not been approved yet (pass-15 P15-01). Those are
 * not looked up here, so pass `emailExitSetUp` to allow a cancel for them alone.
 */
export function planEmergencyExitCancel(params: {
  signers: SettingsSigner[];
  signer: Address;
  compromiseLocked: boolean;
  state: EmergencyExitState | null;
  request: EmergencyExitRequest | null;
  emailExitSetUp?: boolean;
  nowUnixSeconds?: bigint;
}): { cancelsPendingExit: boolean; closesRequest: boolean; endsEmailCodes: boolean } {
  const endsEmailCodes = params.emailExitSetUp ?? false;
  const { state, request } = params;
  if (params.compromiseLocked) {
    assertEd25519EscapeSigner(params.signers, params.signer);
  } else {
    const match = params.signers.find((entry) => entry.identity === params.signer);
    if (!match) {
      throw new Error(`Signer ${params.signer} is not registered on this settings account.`);
    }
    if (match.keyType !== 'ed25519') {
      throw new Error('This CLI signs with Ed25519 keys only; cancel with a passkey in the app.');
    }
  }
  if (!state) {
    throw new Error('Emergency Exit is not configured on this account; there is nothing to cancel.');
  }
  if (state.status === 'active') {
    throw new Error(
      'The Emergency Exit is already Active: its timelock has ended and it can no longer be cancelled.',
    );
  }
  if (state.status === 'pending') {
    const now = params.nowUnixSeconds ?? BigInt(Math.floor(Date.now() / 1000));
    const deadline = emergencyExitCancelDeadline(state);
    if (deadline !== null && now >= deadline) {
      throw new Error(
        `The Emergency Exit timelock ended at ${new Date(Number(deadline) * 1000).toISOString()}; `
          + 'it can no longer be cancelled.',
      );
    }
    return { cancelsPendingExit: true, closesRequest: request !== null, endsEmailCodes };
  }
  if (!request && !endsEmailCodes) {
    throw new Error(
      `The Emergency Exit is ${state.status} and no request is open; there is nothing to cancel.`,
    );
  }
  return { cancelsPendingExit: false, closesRequest: request !== null, endsEmailCodes };
}

/**
 * CancelEmergencyExit (disc 15) signed by an Ed25519 key. An open request's
 * rent goes back to `requestPayer`, which must be the wallet that paid it.
 * The passkey slots (sysvars, separate fee payer) are omitted.
 */
export function buildCancelEmergencyExitInstruction(params: {
  programId: Address;
  settings: Address;
  emergencyExitState: Address;
  emergencyExitRequest: Address;
  signer: Address;
  requestPayer: Address;
}): Instruction {
  return ix(
    params.programId,
    [
      meta(params.settings, AccountRole.WRITABLE),
      meta(params.emergencyExitState, AccountRole.WRITABLE),
      meta(params.emergencyExitRequest, AccountRole.WRITABLE),
      meta(params.signer, AccountRole.READONLY_SIGNER),
      meta(params.requestPayer, AccountRole.WRITABLE),
      meta(SYSTEM_PROGRAM_ADDRESS, AccountRole.READONLY),
    ],
    Buffer.from([DISCRIMINATOR_CANCEL_EMERGENCY_EXIT]),
  );
}
