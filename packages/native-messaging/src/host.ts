import type { Readable, Writable } from 'node:stream';
import { errorResponse, okResponse, parseRequest, ValidationError, type CommandType } from '@game-fart/shared';
import { encodeMessage, FramingError, MessageDecoder } from './framing.js';

export interface HostServices {
  handleCommand(type: CommandType, payload: Record<string, unknown>): Promise<unknown>;
  /** Events go to the extension without a request id. */
  emit(event: string, payload: unknown): void;
  log?(level: 'info' | 'warn' | 'error', message: string): void;
}

/**
 * The native messaging host loop. It validates every request, runs one command
 * at a time and never executes anything the extension sends as code.
 */
export class NativeMessagingHost {
  private readonly decoder = new MessageDecoder();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly services: HostServices,
    private readonly output: Writable,
  ) {}

  private write(value: unknown): void {
    try {
      this.output.write(encodeMessage(value));
    } catch (error) {
      this.services.log?.('error', `Could not write a native message: ${(error as Error).message}`);
    }
  }

  private async dispatch(raw: unknown): Promise<void> {
    let request;
    try {
      request = parseRequest(raw);
    } catch (error) {
      const issues = error instanceof ValidationError ? error.issues.map((issue) => `${issue.field}: ${issue.message}`).join('; ') : String(error);
      this.services.log?.('warn', `Rejected a malformed native message (${issues}).`);
      // No trusted request id, so nothing is answered. Chrome closes the port.
      this.write(errorResponse('unknown', 'BAD_REQUEST', 'Malformed request.'));
      return;
    }
    try {
      const result = await this.services.handleCommand(request.type, request.payload);
      this.write(okResponse(request.id, result));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The command failed.';
      this.services.log?.('error', `${request.type} failed: ${message}`);
      this.write(errorResponse(request.id, 'INTERNAL', message));
    }
  }

  attach(input: Readable): void {
    input.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = this.decoder.push(chunk);
      } catch (error) {
        this.services.log?.('error', `Native messaging frame error: ${(error as FramingError).message}`);
        this.write(errorResponse('unknown', 'BAD_REQUEST', (error as Error).message));
        return;
      }
      for (const message of messages) {
        this.queue = this.queue.then(() => this.dispatch(message)).catch((error: unknown) => {
          this.services.log?.('error', `Native messaging dispatch error: ${String(error)}`);
        });
      }
    });
    input.on('end', () => {
      this.services.log?.('info', 'The extension closed the native messaging port.');
    });
  }

  sendEvent(event: string, payload: unknown): void {
    this.write({ v: 1, type: 'event', event, payload });
  }
}
