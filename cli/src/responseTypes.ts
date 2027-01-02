import {
  AccountRole,
  address,
  type Address,
  type Instruction,
} from '@solana/kit';
import type { ExitSigner } from './mlDsa.js';
import { Buffer } from 'node:buffer';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  SYSTEM_PROGRAM_ADDRESS,
  enumeratePendingActivity,
  parseEscapeConfig,
  parseSettingsHeader,
  type EscapeConfig,
  type PendingEnumerationError,
  type PendingOfframpSummary,
  type PendingSendSummary,
  type SettingsChangeId,
} from './lib.js';
import type { ExitRpc } from './rpc.js';

export const TOKEN_2022_PROGRAM_ID = address(
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
);

export type ResponsePhase =
  | 'lock'
  | 'cancel-emergency-exit'
  | 'cancel-settings-changes'
  | 'cancel-escape-destination'
  | 'cancel-send'
  | 'cancel-offramp'
  | 'sweep-config'
  | 'sweep-token'
  | 'sweep-sol'
  | 'verification';
export type ResponseOperationStatus = 'succeeded' | 'failed' | 'already-complete' | 'skipped';

export type ResponseOperation = {
  id: string;
  attempt: number;
  phase: ResponsePhase;
  target: string;
  status: ResponseOperationStatus;
  signature?: string;
  error?: string;
  detail?: Record<string, string | number | boolean | null>;
  recordedAt: string;
};

export type TokenSweepSnapshot = {
  accountIndex: number;
  smartAccount: string;
  sourceToken: string;
  destinationToken: string;
  mint: string;
  tokenProgram: string;
  rawAmount: string;
  extensionBearing: boolean;
  frozen: boolean;
  rentOnly: boolean;
};

export type SolSweepSnapshot = {
  accountIndex: number;
  smartAccount: string;
  balanceLamports: string;
  rentExemptMinimumLamports: string;
  spendableLamports: string;
};

export type CompromiseResponseReport = {
  schema: 'astrolabe-compromise-response/v1';
  attempt: number;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  outcome: 'running' | 'complete' | 'partial' | 'blocked';
  rpcUrl: string;
  programId: string;
  settings: string;
  escapeSigner: string;
  feePayer: string;
  accountIndices: number[];
  lockConfirmed: boolean;
  destination: string | null;
  pending: {
    sends: PendingSendSummary[];
    offramps: PendingOfframpSummary[];
    enumerationErrors: PendingEnumerationError[];
  };
  remainingPending: {
    sends: PendingSendSummary[];
    offramps: PendingOfframpSummary[];
    enumerationErrors: PendingEnumerationError[];
  } | null;
  sweeps: { tokens: TokenSweepSnapshot[]; sol: SolSweepSnapshot[] };
  operations: ResponseOperation[];
};

export type ResponseSubmit = (
  instructions: Instruction[],
  context: { phase: ResponsePhase; target: Address },
) => Promise<string>;
/** The operator's call on a pending escape destination, named so a different one is not touched. */
export type EscapeDestinationDecision = {
  action: 'cancel' | 'keep';
  pendingDestination: Address;
};

export type RunCompromiseResponseParams = {
  connection: ExitRpc;
  rpcUrl: string;
  programId: Address;
  settings: Address;
  escapeSigner: ExitSigner;
  feePayer: ExitSigner;
  accountIndices: number[];
  submit: ResponseSubmit;
  escapeDestinationDecision?: EscapeDestinationDecision;
  /** Also stop a waiting Emergency Exit. Left alone by default: it may be the owner's. */
  cancelEmergencyExit?: boolean;
  /** Also cancel these waiting settings changes. Left alone by default, and on hold while locked. */
  cancelSettingsChanges?: 'all' | SettingsChangeId[];
  resumeReport?: CompromiseResponseReport;
  onReport?: (report: CompromiseResponseReport) => void | Promise<void>;
  now?: () => Date;
};

export type TokenSweep = TokenSweepSnapshot & {
  source: Address;
  destination: Address;
  mintKey: Address;
  tokenProgramKey: Address;
};

export type SettingsHeader = ReturnType<typeof parseSettingsHeader>;
export type PendingActivity = Awaited<ReturnType<typeof enumeratePendingActivity>>;
export type RecordExtra = Partial<Pick<ResponseOperation, 'signature' | 'error' | 'detail'>>;

/** Everything the phases share; built once by `loadResponseContext`. */
export type ResponseContext = {
  params: RunCompromiseResponseParams;
  report: CompromiseResponseReport;
  attempt: number;
  header: SettingsHeader;
  rentSponsor: Address | null;
  activity: PendingActivity;
  clock: () => Date;
  /** Set when sweeping could promote a pending escape destination nobody vouched for. */
  sweepHold: string | null;
  persist: () => Promise<void>;
  record: (
    phase: ResponsePhase,
    target: Address,
    status: ResponseOperationStatus,
    extra?: RecordExtra,
  ) => Promise<void>;
};

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function unixSeconds(date: Date): bigint {
  return BigInt(Math.floor(date.getTime() / 1000));
}

export function normalizeIndices(indices: number[]): number[] {
  const result = [...new Set(indices)].sort((a, b) => a - b);
  for (const index of result) {
    if (!Number.isInteger(index) || index < 0 || index > 255) {
      throw new Error(`Smart account index must be an integer from 0 to 255: ${index}`);
    }
  }
  return result;
}

export function createAtaIdempotent(params: {
  payer: Address;
  ata: Address;
  owner: Address;
  mint: Address;
  tokenProgram: Address;
}): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.ata, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY },
      { address: params.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
      { address: params.tokenProgram, role: AccountRole.READONLY },
    ],
    data: Buffer.from([1]),
  };
}

export function readTokenAmount(data: Buffer): bigint {
  if (data.length < 165) {
    throw new Error(`token account is ${data.length} bytes; expected at least 165`);
  }
  return data.readBigUInt64LE(64);
}

export function validateResume(
  report: CompromiseResponseReport,
  settings: Address,
  programId: Address,
): void {
  if (report.schema !== 'astrolabe-compromise-response/v1') {
    throw new Error(`Unsupported response report schema: ${String(report.schema)}`);
  }
  if (report.settings !== settings || report.programId !== programId) {
    throw new Error('Resume report settings/program id do not match this response invocation.');
  }
}

export async function readEscapeConfig(
  context: ResponseContext,
  escapeConfig: Address,
): Promise<EscapeConfig | null> {
  const { params } = context;
  const info = await params.connection.getAccountInfo(escapeConfig);
  if (!info || info.owner !== params.programId) return null;
  return parseEscapeConfig(Buffer.from(info.data));
}
