import {
  address,
  addSignersToTransactionMessage,
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Base58EncodedBytes,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
  type SolanaRpcApi,
} from '@solana/kit';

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

export async function signInstructions(params: {
  rpc: Rpc<SolanaRpcApi>;
  instructions: Instruction[];
  feePayer: KeyPairSigner;
  signers: KeyPairSigner[];
}): Promise<{
  signed: Awaited<ReturnType<typeof signTransactionMessageWithSigners>>;
  lastValidBlockHeight: bigint;
}> {
  const { value: latestBlockhash } = await params.rpc
    .getLatestBlockhash({ commitment: EXIT_RPC_COMMITMENT })
    .send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayerSigner(params.feePayer, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => appendTransactionMessageInstructions(params.instructions, tx),
    (tx) => addSignersToTransactionMessage(params.signers, tx),
  );
  return {
    signed: await signTransactionMessageWithSigners(message),
    lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
  };
}

export async function sendAndConfirmInstructions(params: {
  rpc: Rpc<SolanaRpcApi>;
  instructions: Instruction[];
  feePayer: KeyPairSigner;
  signers: KeyPairSigner[];
}): Promise<string> {
  const { signed, lastValidBlockHeight } = await signInstructions(params);
  const signature = await params.rpc.sendTransaction(getBase64EncodedWireTransaction(signed), {
    encoding: 'base64',
    preflightCommitment: EXIT_RPC_COMMITMENT,
  }).send();
  await confirmSignature(params.rpc, signature, lastValidBlockHeight);
  return signature;
}
