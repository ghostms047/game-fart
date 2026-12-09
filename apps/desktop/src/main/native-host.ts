import net from 'node:net';
import { encodeMessage, MAX_MESSAGE_BYTES, MessageDecoder } from '@game-fart/native-messaging';
import { connectBridge, type BridgeInfo } from './bridge.js';
import type { Logger } from './logger.js';

/**
 * Chrome native messaging host process. It never touches the library itself:
 * it authenticates to the running desktop app and pipes validated frames.
 */
export async function runNativeHost(options: {
  bridgeFile: string;
  logger: Logger;
  spawnDesktop: () => void;
}): Promise<void> {
  let socket: net.Socket;
  let info: BridgeInfo;
  try {
    const connected = await connectBridge(options.bridgeFile, { spawnDesktop: options.spawnDesktop });
    socket = connected.socket;
    info = connected.info;
  } catch (error) {
    options.logger.error('native-host.bridge-unavailable', { message: (error as Error).message });
    process.stderr.write(`Game Fart: ${(error as Error).message}\n`);
    process.exit(1);
    return;
  }

  socket.on('error', (error) => {
    options.logger.error('native-host.socket-error', { message: error.message });
    process.exit(1);
  });

  // Authenticate before any frame is forwarded.
  const authenticated = await new Promise<boolean>((resolve) => {
    const decoder = new MessageDecoder(64 * 1024);
    const timer = setTimeout(() => resolve(false), 5000);
    const onData = (chunk: Buffer): void => {
      let messages: unknown[];
      try {
        messages = decoder.push(chunk);
      } catch {
        clearTimeout(timer);
        resolve(false);
        return;
      }
      for (const message of messages) {
        const record = message as { ok?: boolean; result?: { authenticated?: boolean } };
        if (record?.ok === true && record.result?.authenticated === true) {
          clearTimeout(timer);
          socket.off('data', onData);
          resolve(true);
          return;
        }
      }
    };
    socket.on('data', onData);
    socket.write(encodeMessage({ v: 1, id: 'auth', type: 'AUTH', payload: { token: info.token } }));
  });

  if (!authenticated) {
    options.logger.error('native-host.auth-failed', {});
    process.stderr.write('Game Fart: the desktop app rejected the native host connection.\n');
    process.exit(1);
    return;
  }

  options.logger.info('native-host.connected', { port: info.port });

  process.stdin.on('data', (chunk: Buffer) => {
    if (chunk.byteLength > MAX_MESSAGE_BYTES + 4) {
      options.logger.warn('native-host.message-too-large', { bytes: chunk.byteLength });
      return;
    }
    socket.write(chunk);
  });
  process.stdin.on('end', () => {
    socket.end();
    setTimeout(() => process.exit(0), 200).unref();
  });
  socket.on('data', (chunk: Buffer) => process.stdout.write(chunk));
  socket.on('close', () => {
    setTimeout(() => process.exit(0), 100).unref();
  });
}
