/** Chrome native messaging uses a 4 byte native-endian (little endian) length prefix. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export class FramingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FramingError';
  }
}

export function encodeMessage(value: unknown): Uint8Array {
  const json = Buffer.from(JSON.stringify(value), 'utf8');
  if (json.byteLength > MAX_MESSAGE_BYTES) {
    throw new FramingError('The message is too large.');
  }
  const out = Buffer.alloc(4 + json.byteLength);
  out.writeUInt32LE(json.byteLength, 0);
  json.copy(out, 4);
  return new Uint8Array(out);
}

/** Incremental decoder for the native messaging framing. */
export class MessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  constructor(private readonly maxBytes = MAX_MESSAGE_BYTES) {}

  push(chunk: Uint8Array): unknown[] {
    this.buffer = this.buffer.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, Buffer.from(chunk)]);
    const messages: unknown[] = [];
    while (this.buffer.byteLength >= 4) {
      const length = this.buffer.readUInt32LE(0);
      if (length === 0) throw new FramingError('Received an empty message.');
      if (length > this.maxBytes) throw new FramingError('Received a message larger than the limit.');
      if (this.buffer.byteLength < 4 + length) break;
      const payload = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.toString('utf8'));
      } catch {
        throw new FramingError('Received a message that is not valid JSON.');
      }
      messages.push(parsed);
    }
    return messages;
  }
}
