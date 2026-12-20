import { describe, expect, it } from 'vitest';
import { address, generateKeyPairSigner, type Instruction } from '@solana/kit';
import {
  EXIT_RPC_COMMITMENT,
  confirmSignature,
  createExitRpc,
  sendAndConfirmInstructions,
  signInstructions,
} from '../src/rpc.js';

const ACCOUNT = address('22222222222222222222222222222222222222222222');
const PROGRAM = address('33333333333333333333333333333333333333333333');
const OWNER = address('44444444444444444444444444444444444444444444');
const TOKEN_PROGRAM = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const SYSTEM_PROGRAM = address('11111111111111111111111111111111');
const BLOCKHASH = '11111111111111111111111111111111';
const SIGNATURE =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';

type RecordedRpcCall = { method: string; params: unknown[] };

async function withMockRpcFetch<T>(
  handler: (call: RecordedRpcCall) => unknown,
  fn: (calls: RecordedRpcCall[]) => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const calls: RecordedRpcCall[] = [];
  globalThis.fetch = (async (_input: unknown, init?: { body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      id: number;
      method: string;
      params?: unknown[];
    };
    const call: RecordedRpcCall = { method: body.method, params: body.params ?? [] };
    calls.push(call);
    const result = handler(call);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

describe('rpc commitment parity (D162)', () => {
  it('passes commitment: confirmed on every createExitRpc method', async () => {
    await withMockRpcFetch(
      (call) => {
        switch (call.method) {
          case 'getAccountInfo':
            return {
              context: { slot: 100 },
              value: {
                data: [Buffer.from([1, 2, 3]).toString('base64'), 'base64'],
                owner: SYSTEM_PROGRAM,
                lamports: 1_000_000,
                executable: false,
                rentEpoch: 0,
              },
            };
          case 'getProgramAccounts':
            return [
              {
                pubkey: ACCOUNT,
                account: {
                  data: [Buffer.from([4, 5]).toString('base64'), 'base64'],
                  owner: PROGRAM,
                  lamports: 500_000,
                  executable: false,
                  rentEpoch: 0,
                },
              },
            ];
          case 'getTokenAccountsByOwner':
            return {
              context: { slot: 100 },
              value: [
                {
                  pubkey: ACCOUNT,
                  account: {
                    data: [Buffer.from([6, 7]).toString('base64'), 'base64'],
                    owner: TOKEN_PROGRAM,
                    lamports: 2_039_280,
                    executable: false,
                    rentEpoch: 0,
                  },
                },
              ],
            };
          case 'getMinimumBalanceForRentExemption':
            return 890_880;
          default:
            throw new Error(`Unexpected RPC method: ${call.method}`);
        }
      },
      async (calls) => {
        const { exitRpc } = createExitRpc('http://mock-rpc.local');

        const info = await exitRpc.getAccountInfo(ACCOUNT);
        expect(info?.data).toEqual(Uint8Array.from([1, 2, 3]));

        const programAccounts = await exitRpc.getProgramAccounts(PROGRAM, {
          filters: [{ dataSize: 64 }, { memcmp: { offset: 8, bytes: OWNER } }],
        });
        expect(programAccounts).toHaveLength(1);

        const tokenAccounts = await exitRpc.getTokenAccountsByOwner(OWNER, {
          programId: TOKEN_PROGRAM,
        });
        expect(tokenAccounts).toHaveLength(1);

        const rent = await exitRpc.getMinimumBalanceForRentExemption(128);
        expect(rent).toBe(890_880n);

        expect(calls.map((c) => c.method)).toEqual([
          'getAccountInfo',
          'getProgramAccounts',
          'getTokenAccountsByOwner',
          'getMinimumBalanceForRentExemption',
        ]);

        // Every read method must explicitly pass commitment: 'confirmed'.
        expect((calls[0].params[1] as { commitment?: string }).commitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
        expect((calls[1].params[1] as { commitment?: string }).commitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
        expect((calls[2].params[2] as { commitment?: string }).commitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
        expect((calls[3].params[1] as { commitment?: string }).commitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
      },
    );
  });

  it('passes confirmed commitment on getLatestBlockhash, sendTransaction preflight, and getBlockHeight', async () => {
    const feePayer = await generateKeyPairSigner();
    const dummyIx: Instruction = {
      programAddress: SYSTEM_PROGRAM,
      accounts: [],
      data: Uint8Array.from([0]),
    };

    // 1. signInstructions + sendAndConfirmInstructions (normal confirmed path)
    await withMockRpcFetch(
      (call) => {
        switch (call.method) {
          case 'getLatestBlockhash':
            return {
              context: { slot: 200 },
              value: { blockhash: BLOCKHASH, lastValidBlockHeight: 500 },
            };
          case 'sendTransaction':
            return SIGNATURE;
          case 'getSignatureStatuses':
            return {
              context: { slot: 201 },
              value: [{ slot: 201, confirmations: 1, err: null, confirmationStatus: 'confirmed' }],
            };
          default:
            throw new Error(`Unexpected RPC method: ${call.method}`);
        }
      },
      async (calls) => {
        const { rpc } = createExitRpc('http://mock-rpc.local');

        await signInstructions({ rpc, instructions: [dummyIx], feePayer, signers: [] });
        const sig = await sendAndConfirmInstructions({
          rpc,
          instructions: [dummyIx],
          feePayer,
          signers: [],
        });
        expect(sig).toBe(SIGNATURE);

        const blockhashCalls = calls.filter((c) => c.method === 'getLatestBlockhash');
        expect(blockhashCalls).toHaveLength(2);
        for (const call of blockhashCalls) {
          expect((call.params[0] as { commitment?: string }).commitment).toBe(EXIT_RPC_COMMITMENT);
        }

        const sendCall = calls.find((c) => c.method === 'sendTransaction');
        expect(sendCall).toBeDefined();
        expect((sendCall!.params[1] as { preflightCommitment?: string }).preflightCommitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
      },
    );

    // 2. confirmSignature expiry check polls getBlockHeight at confirmed commitment
    await withMockRpcFetch(
      (call) => {
        switch (call.method) {
          case 'getSignatureStatuses':
            return { context: { slot: 501 }, value: [null] };
          case 'getBlockHeight':
            return 501;
          default:
            throw new Error(`Unexpected RPC method: ${call.method}`);
        }
      },
      async (calls) => {
        const { rpc } = createExitRpc('http://mock-rpc.local');
        await expect(confirmSignature(rpc, SIGNATURE, 500n)).rejects.toThrow(
          /blockhash expired before confirmation/,
        );
        const heightCall = calls.find((c) => c.method === 'getBlockHeight');
        expect(heightCall).toBeDefined();
        expect((heightCall!.params[0] as { commitment?: string }).commitment).toBe(
          EXIT_RPC_COMMITMENT,
        );
      },
    );
  });
});
