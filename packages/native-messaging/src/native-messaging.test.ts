import { describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { MessageDecoder, encodeMessage, FramingError } from '../src/framing.js';
import { NativeMessagingHost } from '../src/host.js';

function readMessages(chunks: Uint8Array[]): unknown[] {
  const decoder = new MessageDecoder();
  const out: unknown[] = [];
  for (const chunk of chunks) out.push(...decoder.push(chunk));
  return out;
}

describe('framing', () => {
  it('round-trips a message', () => {
    const bytes = encodeMessage({ v: 1, id: '1', type: 'PING' });
    expect(readMessages([bytes])).toEqual([{ v: 1, id: '1', type: 'PING' }]);
  });

  it('handles fragmented and combined messages', () => {
    const a = encodeMessage({ n: 1 });
    const b = encodeMessage({ n: 2 });
    const both = new Uint8Array([...a, ...b]);
    expect(readMessages([both])).toEqual([{ n: 1 }, { n: 2 }]);
    expect(readMessages([a.subarray(0, 2), a.subarray(2), b])).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('rejects invalid JSON and oversized messages', () => {
    const bad = Buffer.alloc(6);
    bad.writeUInt32LE(2, 0);
    bad.write('{x', 4);
    expect(() => readMessages([new Uint8Array(bad)])).toThrow(FramingError);
    const huge = Buffer.alloc(4);
    huge.writeUInt32LE(32 * 1024 * 1024, 0);
    expect(() => readMessages([new Uint8Array(huge)])).toThrow(/larger than/);
  });
});

describe('native host', () => {
  function hostWith(handler = vi.fn(async () => ({ pong: true }))) {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: Uint8Array[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(new Uint8Array(chunk)));
    const host = new NativeMessagingHost({ handleCommand: handler, emit: () => {}, log: () => {} }, output);
    host.attach(input);
    return { host, input, chunks };
  }

  async function flush() {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  it('answers a valid command', async () => {
    const { input, chunks } = hostWith();
    input.write(encodeMessage({ v: 1, id: 'req-1', type: 'PING', payload: {} }));
    await flush();
    expect(readMessages(chunks)).toEqual([{ v: 1, id: 'req-1', ok: true, result: { pong: true } }]);
  });

  it('rejects malformed messages without running the handler', async () => {
    const handler = vi.fn(async () => ({}));
    const { input, chunks } = hostWith(handler);
    input.write(encodeMessage({ id: 'x', type: 'rm -rf /' }));
    await flush();
    expect(handler).not.toHaveBeenCalled();
    const responses = readMessages(chunks) as Array<{ ok: boolean; error?: { code: string } }>;
    expect(responses[0]?.ok).toBe(false);
    expect(responses[0]?.error?.code).toBe('BAD_REQUEST');
  });

  it('turns handler errors into an error response', async () => {
    const { input, chunks } = hostWith(vi.fn(async () => {
      throw new Error('Disk is full.');
    }));
    input.write(encodeMessage({ v: 1, id: 'req-2', type: 'GET_LIBRARY', payload: {} }));
    await flush();
    const responses = readMessages(chunks) as Array<{ ok: boolean; error?: { message: string } }>;
    expect(responses[0]?.ok).toBe(false);
    expect(responses[0]?.error?.message).toBe('Disk is full.');
  });

  it('emits events', async () => {
    const { host, chunks } = hostWith();
    host.sendEvent('DOWNLOAD_PROGRESS', { percent: 50 });
    await flush();
    expect(readMessages(chunks)).toEqual([{ v: 1, type: 'event', event: 'DOWNLOAD_PROGRESS', payload: { percent: 50 } }]);
  });
});
