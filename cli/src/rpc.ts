import {
  address,
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signBytes,
  signTransactionMessageWithSigners,
  type Address,
  type Base58EncodedBytes,
  type Base64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
  type SolanaRpcApi,
} from '@solana/kit';
import { isMlDsaSigner, type ExitSigner } from './mlDsa.js';

export type AccountInfo = {
  data: Uint8Array;
  owner: Address;
  lamports: number | bigint;
};

export type ProgramAccountFilter =
  | { dataSize: number }
  | { memcmp: { offset: number; bytes: string } };

export type ExitRpc = {
  getAccountInfo(account: Address): Promise<AccountInfo | null>;
  getProgramAccounts(
    programId: Address,
    config: { filters: ProgramAccountFilter[] },
  ): Promise<Array<{ pubkey: Address; account: AccountInfo }>>;
  getTokenAccountsByOwner(
    owner: Address,
    filter: { programId: Address },
  ): Promise<Array<{ pubkey: Address; account: AccountInfo }>>;
  getMinimumBalanceForRentExemption(size: number): Promise<number | bigint>;
};

function decodeBase64Account(data: unknown): Uint8Array {
  if (Array.isArray(data) && typeof data[0] === 'string') {
    return Uint8Array.from(Buffer.from(data[0], 'base64'));
  }
  if (data instanceof Uint8Array) return data;
  if (Buffer.isBuffer(data)) return Uint8Array.from(data);
  throw new Error('Unsupported account data encoding.');
}

/**
 * Unified commitment for all exit-CLI reads, blockhash fetches, preflight
 * simulations, and confirmation checks. Must match `confirmSignature`'s
 * `'confirmed'` return threshold so follow-up reads never observe stale
 * `'finalized'` state (~13 s behind on mainnet).
 */
export const EXIT_RPC_COMMITMENT = 'confirmed' as const;

export function createExitRpc(rpcUrl: string): {
  rpc: Rpc<SolanaRpcApi>;
  exitRpc: ExitRpc;
} {
  const rpc = createSolanaRpc(rpcUrl);
  const exitRpc: ExitRpc = {
    async getAccountInfo(account) {
      const { value } = await rpc
        .getAccountInfo(account, { encoding: 'base64', commitment: EXIT_RPC_COMMITMENT })
        .send();
      if (!value) return null;
      return {
        data: decodeBase64Account(value.data),
        owner: address(value.owner),
        lamports: value.lamports,
      };
    },
    async getProgramAccounts(programId, config) {
      const accounts = await rpc.getProgramAccounts(programId, {
        encoding: 'base64',
        commitment: EXIT_RPC_COMMITMENT,
        filters: config.filters.map((filter) =>
          'dataSize' in filter
            ? { dataSize: BigInt(filter.dataSize) }
            : {
                memcmp: {
                  offset: BigInt(filter.memcmp.offset),
                  bytes: filter.memcmp.bytes as Base58EncodedBytes,
                  encoding: 'base58' as const,
                },
              },
        ),
      }).send();
      return accounts.map((entry) => ({
        pubkey: address(entry.pubkey),
        account: {
          data: decodeBase64Account(entry.account.data),
          owner: address(entry.account.owner),
          lamports: entry.account.lamports,
        },
      }));
    },
    async getTokenAccountsByOwner(owner, filter) {
      const { value } = await rpc.getTokenAccountsByOwner(
        owner,
        { programId: filter.programId },
        { encoding: 'base64', commitment: EXIT_RPC_COMMITMENT },
      ).send();
      return (value ?? []).map((entry) => ({
        pubkey: address(entry.pubkey),
        account: {
          data: decodeBase64Account(entry.account.data),
          owner: address(entry.account.owner),
          lamports: entry.account.lamports,
        },
      }));
    },
    async getMinimumBalanceForRentExemption(size) {
      return rpc
        .getMinimumBalanceForRentExemption(BigInt(size), { commitment: EXIT_RPC_COMMITMENT })
        .send();
    },
  };
  return { rpc, exitRpc };
}

export async function confirmSignature(
  rpc: Rpc<SolanaRpcApi>,
  signature: string,
  lastValidBlockHeight: bigint,
): Promise<void> {
  for (;;) {
    const { value } = await rpc.getSignatureStatuses([signature as never]).send();
    const status = value[0];
    if (status?.err) {
      throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
    }
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') {
      return;
    }
    const height = await rpc.getBlockHeight({ commitment: EXIT_RPC_COMMITMENT }).send();
    if (height > lastValidBlockHeight) {
      throw new Error('Transaction failed: blockhash expired before confirmation.');
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/** What v0 gives a transaction without compute-budget instructions. v1 and v2 default to zero. */
const COMPUTE_UNITS_PER_INSTRUCTION = 200_000;
const MAX_COMPUTE_UNITS = 1_400_000;
const LOADED_ACCOUNTS_DATA_LIMIT = 64 * 1024 * 1024;

/** SIMD-0759: v2 is the v1 message with this version byte, then typed signatures. */
const V1_VERSION_BYTE = 129;
const V2_VERSION_BYTE = 130;
const ED25519_SCHEME = 0;

/** A v2 transaction, which ML-DSA-44 signers need. Kit's releases cannot build one yet. */
export async function encodeV2Transaction(params: {
  instructions: Instruction[];
  feePayer: ExitSigner;
  signers: ExitSigner[];
  lifetime: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];
}): Promise<Uint8Array> {
  const compiled = compileTransaction(pipe(
    createTransactionMessage({ version: 1 }),
    (tx) => setTransactionMessageFeePayer(params.feePayer.address, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(params.lifetime, tx),
    (tx) => setTransactionMessageConfig({
      computeUnitLimit: Math.min(params.instructions.length * COMPUTE_UNITS_PER_INSTRUCTION, MAX_COMPUTE_UNITS),
      loadedAccountsDataSizeLimit: LOADED_ACCOUNTS_DATA_LIMIT,
    }, tx),
    (tx) => appendTransactionMessageInstructions(params.instructions, tx),
  ));
  const message = new Uint8Array(compiled.messageBytes);
  if (message[0] !== V1_VERSION_BYTE) throw new Error(`Expected a v1 message, got version byte ${message[0]}.`);
  message[0] = V2_VERSION_BYTE;

  const available = [params.feePayer, ...params.signers];
  const parts: Uint8Array[] = [message];
  // Kit keeps this map in the message's signer order.
  for (const required of Object.keys(compiled.signatures)) {
    const signer = available.find((candidate) => candidate.address === required);
    if (!signer) throw new Error(`Missing the key that signs for ${required}.`);
    if (isMlDsaSigner(signer)) {
      parts.push(Uint8Array.of(signer.scheme, signer.bump), signer.publicKey, signer.sign(message));
    } else {
      parts.push(Uint8Array.of(ED25519_SCHEME), await signBytes(signer.keyPair.privateKey, message));
    }
  }
  return new Uint8Array(Buffer.concat(parts));
}

export async function signInstructions(params: {
  rpc: Rpc<SolanaRpcApi>;
  instructions: Instruction[];
  feePayer: ExitSigner;
  signers: ExitSigner[];
}): Promise<{
  /** The signed transaction, base64. */
  wire: Base64EncodedWireTransaction;
  lastValidBlockHeight: bigint;
}> {
  const { value: latestBlockhash } = await params.rpc
    .getLatestBlockhash({ commitment: EXIT_RPC_COMMITMENT })
    .send();
  const { lastValidBlockHeight } = latestBlockhash;
  const { feePayer, signers } = params;
  const keypairs = signers.filter((signer) => !isMlDsaSigner(signer)) as KeyPairSigner[];
  if (isMlDsaSigner(feePayer) || keypairs.length !== signers.length) {
    const bytes = await encodeV2Transaction({ ...params, lifetime: latestBlockhash });
    return { wire: Buffer.from(bytes).toString('base64') as Base64EncodedWireTransaction, lastValidBlockHeight };
  }
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(params.instructions, tx),
    (tx) => addSignersToTransactionMessage(keypairs, tx),
  );
  return {
    wire: getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message)),
    lastValidBlockHeight,
  };
}

export async function sendAndConfirmInstructions(params: {
  rpc: Rpc<SolanaRpcApi>;
  instructions: Instruction[];
  feePayer: ExitSigner;
  signers: ExitSigner[];
}): Promise<string> {
  const { wire, lastValidBlockHeight } = await signInstructions(params);
  const signature = await params.rpc.sendTransaction(wire, {
    encoding: 'base64',
    preflightCommitment: EXIT_RPC_COMMITMENT,
  }).send();
  await confirmSignature(params.rpc, signature, lastValidBlockHeight);
  return signature;
}
