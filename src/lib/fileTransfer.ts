import type { LogLevel } from './logger';
import {
  CHUNK_SIZE,
  HIGH_WATER_MARK,
  LOW_WATER_MARK,
  MAX_FILE_SIZE,
  formatDuration,
  formatSpeed,
  generatePeerId,
  parseFileControlMessage,
  type FileControlMessage,
} from './protocol';

export type TransferStatus =
  | 'queued'
  | 'sending'
  | 'waiting-ack'
  | 'receiving'
  | 'completed'
  | 'error';

export interface TransferItem {
  id: string;
  direction: 'send' | 'receive';
  name: string;
  size: number;
  mime: string;
  transferredBytes: number;
  percent: number;
  speedMBps: string;
  elapsedMs: number;
  status: TransferStatus;
  error?: string;
  blob?: Blob;
  url?: string;
  canShare?: boolean;
}

interface OutgoingJob {
  id: string;
  file: File;
}

interface IncomingState {
  id: string;
  name: string;
  size: number;
  mime: string;
  chunks: ArrayBuffer[];
  receivedBytes: number;
  startedAt: number;
  lastUiUpdate: number;
  rejected?: boolean;
}

interface PendingAck {
  resolve: (result: { ok: true; bytes: number } | { ok: false; reason: string }) => void;
  reject: (err: Error) => void;
}

function testCanShare(name: string, mime: string): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof navigator.canShare !== 'function'
  ) {
    return false;
  }
  try {
    const probe = new File(['x'], name, { type: mime || 'application/octet-stream' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export class FileTransferController {
  private channel: RTCDataChannel | null = null;
  private onItemsChange: (items: TransferItem[]) => void;
  private onLog: (level: LogLevel, message: string) => void;

  private items: TransferItem[] = [];
  private sendQueue: OutgoingJob[] = [];
  private isSending = false;
  private pendingAckId: string | null = null;
  private pendingAck: PendingAck | null = null;
  private incoming: IncomingState | null = null;
  private disposed = false;

  private wakeLock: WakeLockSentinel | null = null;
  private wakeLockNotifiedUnsupported = false;
  private visibilityHandler: (() => void) | null = null;
  private cancelActiveDrain: (() => void) | null = null;

  constructor(
    onItemsChange: (items: TransferItem[]) => void,
    onLog: (level: LogLevel, message: string) => void,
  ) {
    this.onItemsChange = onItemsChange;
    this.onLog = onLog;

    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible' && this.hasActiveTransfer()) {
        void this.ensureWakeLock();
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  setChannel(channel: RTCDataChannel | null): void {
    this.channel = channel;
    if (channel) {
      channel.bufferedAmountLowThreshold = LOW_WATER_MARK;
    }
  }

  enqueueFiles(files: FileList | File[]): void {
    if (this.disposed) return;
    const list = Array.from(files);
    if (list.length === 0) return;

    for (const file of list) {
      const id = generatePeerId();
      if (file.size > MAX_FILE_SIZE) {
        const reason = `File exceeds the 300 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB). The limit exists because the receiving browser keeps chunks in memory to assemble the file before saving, which can crash tabs on mobile devices.`;
        this.items.push({
          id,
          direction: 'send',
          name: file.name,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          transferredBytes: 0,
          percent: 0,
          speedMBps: '0.00 MB/s',
          elapsedMs: 0,
          status: 'error',
          error: reason,
        });
        this.onLog('warn', `Skipped "${file.name}": exceeds 300 MB limit`);
        continue;
      }

      this.items.push({
        id,
        direction: 'send',
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        transferredBytes: 0,
        percent: 0,
        speedMBps: '0.00 MB/s',
        elapsedMs: 0,
        status: 'queued',
      });
      this.sendQueue.push({ id, file });
      this.onLog('info', `Queued "${file.name}" (${file.size} bytes)`);
    }

    this.emitItems();
    void this.processSendQueue();
  }

  handleIncomingMessage(data: string | ArrayBuffer): void {
    if (this.disposed) return;

    if (typeof data === 'string') {
      const msg = parseFileControlMessage(data);
      if (!msg) {
        this.onLog('warn', 'Ignored unrecognized text message on data channel');
        return;
      }
      this.handleControlMessage(msg);
      return;
    }

    // Binary chunk belongs to the currently active incoming file
    if (!this.incoming) {
      this.onLog('warn', `Received unexpected binary chunk (${data.byteLength} bytes) with no active file`);
      return;
    }

    if (this.incoming.rejected) {
      return;
    }

    this.incoming.chunks.push(data);
    this.incoming.receivedBytes += data.byteLength;

    const now = performance.now();
    if (now - this.incoming.lastUiUpdate >= 100 || this.incoming.receivedBytes >= this.incoming.size) {
      this.incoming.lastUiUpdate = now;
      const elapsedMs = Math.max(1, now - this.incoming.startedAt);
      const pct =
        this.incoming.size > 0
          ? Math.min(100, (this.incoming.receivedBytes / this.incoming.size) * 100)
          : 100;
      this.updateItem(this.incoming.id, {
        transferredBytes: this.incoming.receivedBytes,
        percent: pct,
        elapsedMs,
        speedMBps: formatSpeed(this.incoming.receivedBytes, elapsedMs),
      });
    }
  }

  handleDisconnect(reason: string): void {
    if (this.cancelActiveDrain) {
      this.cancelActiveDrain();
      this.cancelActiveDrain = null;
    }

    if (this.pendingAck) {
      this.pendingAck.reject(new Error(reason));
      this.pendingAck = null;
      this.pendingAckId = null;
    }

    if (this.incoming) {
      this.updateItem(this.incoming.id, {
        status: 'error',
        error: `Transfer interrupted: ${reason}`,
      });
      this.incoming.chunks = [];
      this.incoming = null;
    }

    // Mark remaining queued or sending items as failed
    this.sendQueue = [];
    let changed = false;
    this.items = this.items.map((item) => {
      if (item.status === 'queued' || item.status === 'sending' || item.status === 'waiting-ack') {
        changed = true;
        return { ...item, status: 'error', error: `Transfer interrupted: ${reason}` };
      }
      return item;
    });
    if (changed) {
      this.emitItems();
    }
    this.isSending = false;
    this.channel = null;
    void this.releaseWakeLock();
  }

  private handleControlMessage(msg: FileControlMessage): void {
    switch (msg.type) {
      case 'file-start': {
        if (this.incoming && !this.incoming.rejected) {
          this.onLog('warn', `Received new file-start while "${this.incoming.name}" was still open`);
          this.updateItem(this.incoming.id, {
            status: 'error',
            error: 'Superseded by a new incoming file before file-end arrived.',
          });
          this.incoming.chunks = [];
        }

        const now = performance.now();
        if (msg.size > MAX_FILE_SIZE) {
          const reason = `File exceeds the 300 MB limit (${msg.size} bytes).`;
          this.incoming = {
            id: msg.id,
            name: msg.name,
            size: msg.size,
            mime: msg.mime,
            chunks: [],
            receivedBytes: 0,
            startedAt: now,
            lastUiUpdate: now,
            rejected: true,
          };
          this.items.push({
            id: msg.id,
            direction: 'receive',
            name: msg.name,
            size: msg.size,
            mime: msg.mime,
            transferredBytes: 0,
            percent: 0,
            speedMBps: '0.00 MB/s',
            elapsedMs: 0,
            status: 'error',
            error: reason,
          });
          this.emitItems();
          this.sendJson({ type: 'file-error', id: msg.id, reason });
          this.onLog('warn', `Rejected incoming "${msg.name}": ${reason}`);
          return;
        }

        this.incoming = {
          id: msg.id,
          name: msg.name,
          size: msg.size,
          mime: msg.mime,
          chunks: [],
          receivedBytes: 0,
          startedAt: now,
          lastUiUpdate: now,
        };
        this.items.push({
          id: msg.id,
          direction: 'receive',
          name: msg.name,
          size: msg.size,
          mime: msg.mime,
          transferredBytes: 0,
          percent: msg.size === 0 ? 100 : 0,
          speedMBps: '0.00 MB/s',
          elapsedMs: 0,
          status: 'receiving',
        });
        this.emitItems();
        this.onLog('info', `rx file-start: "${msg.name}" (${msg.size} bytes)`);
        void this.ensureWakeLock();
        break;
      }

      case 'file-end': {
        const current = this.incoming;
        if (!current || current.id !== msg.id) {
          this.sendJson({
            type: 'file-error',
            id: msg.id,
            reason: 'No matching active file-start for this file-end.',
          });
          this.onLog('warn', `rx file-end for unknown transfer id ${msg.id.slice(0, 8)}`);
          return;
        }

        this.incoming = null;
        if (current.rejected) {
          void this.releaseWakeLockIfIdle();
          return;
        }

        const elapsedMs = Math.max(1, performance.now() - current.startedAt);
        const speedMBps = formatSpeed(current.receivedBytes, elapsedMs);

        if (current.receivedBytes !== current.size) {
          const reason = `Byte count mismatch: expected ${current.size}, received ${current.receivedBytes}`;
          current.chunks = [];
          this.updateItem(current.id, {
            status: 'error',
            error: reason,
            transferredBytes: current.receivedBytes,
            elapsedMs,
            speedMBps,
          });
          this.sendJson({ type: 'file-error', id: current.id, reason });
          this.onLog('error', `Receive failed "${current.name}": ${reason}`);
          void this.releaseWakeLockIfIdle();
          return;
        }

        try {
          const mime = current.mime || 'application/octet-stream';
          const blob = new Blob(current.chunks, { type: mime });
          current.chunks = [];
          const url = URL.createObjectURL(blob);
          const canShare = testCanShare(current.name, mime);

          this.updateItem(current.id, {
            status: 'completed',
            transferredBytes: current.receivedBytes,
            percent: 100,
            elapsedMs,
            speedMBps,
            blob,
            url,
            canShare,
          });
          this.sendJson({
            type: 'file-received',
            id: current.id,
            bytes: current.receivedBytes,
          });
          this.onLog(
            'info',
            `Received "${current.name}" (${current.receivedBytes} bytes, ${speedMBps}, ${formatDuration(elapsedMs)})`,
          );
        } catch (err) {
          current.chunks = [];
          const reason = err instanceof Error ? err.message : 'Failed to assemble received file.';
          this.updateItem(current.id, {
            status: 'error',
            error: reason,
            elapsedMs,
          });
          this.sendJson({ type: 'file-error', id: current.id, reason });
          this.onLog('error', `Failed to assemble "${current.name}": ${reason}`);
        }

        void this.releaseWakeLockIfIdle();
        break;
      }

      case 'file-received': {
        if (this.pendingAckId === msg.id && this.pendingAck) {
          const ack = this.pendingAck;
          this.pendingAck = null;
          this.pendingAckId = null;
          ack.resolve({ ok: true, bytes: msg.bytes });
        }
        break;
      }

      case 'file-error': {
        if (this.pendingAckId === msg.id && this.pendingAck) {
          const ack = this.pendingAck;
          this.pendingAck = null;
          this.pendingAckId = null;
          ack.resolve({ ok: false, reason: msg.reason });
        }
        break;
      }
    }
  }

  private async processSendQueue(): Promise<void> {
    if (this.isSending || this.disposed) return;
    this.isSending = true;

    await this.ensureWakeLock();

    while (this.sendQueue.length > 0 && !this.disposed) {
      const job = this.sendQueue.shift()!;
      const dc = this.channel;
      if (!dc || dc.readyState !== 'open') {
        this.updateItem(job.id, {
          status: 'error',
          error: 'Data channel is not open.',
        });
        this.onLog('error', `Cannot send "${job.file.name}": data channel not open`);
        continue;
      }

      await this.sendSingleFile(dc, job);
    }

    this.isSending = false;
    await this.releaseWakeLockIfIdle();
  }

  private async sendSingleFile(dc: RTCDataChannel, job: OutgoingJob): Promise<void> {
    const { id, file } = job;
    const mime = file.type || 'application/octet-stream';
    const startedAt = performance.now();
    let lastUiUpdate = startedAt;
    let offset = 0;

    this.updateItem(id, {
      status: 'sending',
      transferredBytes: 0,
      percent: file.size === 0 ? 100 : 0,
      speedMBps: '0.00 MB/s',
      elapsedMs: 0,
    });
    this.onLog('info', `tx file-start: "${file.name}" (${file.size} bytes)`);

    try {
      this.sendJson({
        type: 'file-start',
        id,
        name: file.name,
        size: file.size,
        mime,
      });

      while (offset < file.size) {
        if (this.disposed || dc.readyState !== 'open') {
          throw new Error('Data channel closed during transfer.');
        }

        if (dc.bufferedAmount > HIGH_WATER_MARK) {
          await this.waitForBufferDrain(dc);
        }

        const end = Math.min(offset + CHUNK_SIZE, file.size);
        const chunkBuffer = await file.slice(offset, end).arrayBuffer();

        if (this.disposed || dc.readyState !== 'open') {
          throw new Error('Data channel closed during transfer.');
        }

        dc.send(chunkBuffer);
        offset = end;

        const now = performance.now();
        if (now - lastUiUpdate >= 100 || offset === file.size) {
          lastUiUpdate = now;
          const elapsedMs = Math.max(1, now - startedAt);
          this.updateItem(id, {
            transferredBytes: offset,
            percent: Math.min(100, (offset / file.size) * 100),
            elapsedMs,
            speedMBps: formatSpeed(offset, elapsedMs),
          });
        }
      }

      this.sendJson({ type: 'file-end', id });
      const sentElapsedMs = Math.max(1, performance.now() - startedAt);
      const sentSpeed = formatSpeed(file.size, sentElapsedMs);
      this.updateItem(id, {
        status: 'waiting-ack',
        transferredBytes: file.size,
        percent: 100,
        elapsedMs: sentElapsedMs,
        speedMBps: sentSpeed,
      });
      this.onLog('info', `tx file-end: "${file.name}" (waiting for receiver verification)`);

      const ackResult = await this.waitForAck(id);
      const finalElapsedMs = Math.max(1, performance.now() - startedAt);
      const finalSpeed = formatSpeed(file.size, finalElapsedMs);

      if (ackResult.ok) {
        this.updateItem(id, {
          status: 'completed',
          elapsedMs: finalElapsedMs,
          speedMBps: finalSpeed,
        });
        this.onLog(
          'info',
          `Confirmed "${file.name}" (${ackResult.bytes} bytes, ${finalSpeed}, ${formatDuration(finalElapsedMs)})`,
        );
      } else {
        this.updateItem(id, {
          status: 'error',
          error: `Receiver error: ${ackResult.reason}`,
          elapsedMs: finalElapsedMs,
          speedMBps: finalSpeed,
        });
        this.onLog('error', `Receiver rejected "${file.name}": ${ackResult.reason}`);
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'File send failed.';
      this.updateItem(id, {
        status: 'error',
        error: reason,
        elapsedMs: Math.max(1, performance.now() - startedAt),
      });
      this.onLog('error', `Send failed "${file.name}": ${reason}`);
    }
  }

  private waitForBufferDrain(dc: RTCDataChannel): Promise<void> {
    dc.bufferedAmountLowThreshold = LOW_WATER_MARK;

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        dc.removeEventListener('bufferedamountlow', onLow);
        dc.removeEventListener('close', onClose);
        dc.removeEventListener('error', onClose);
        clearInterval(poll);
        if (this.cancelActiveDrain === onCancel) {
          this.cancelActiveDrain = null;
        }
        fn();
      };

      const onLow = () => {
        if (dc.bufferedAmount <= LOW_WATER_MARK) {
          finish(resolve);
        }
      };

      const onClose = () => finish(() => reject(new Error('Data channel closed while waiting for buffer.')));
      const onCancel = () => finish(() => reject(new Error('Transfer cancelled.')));

      this.cancelActiveDrain = onCancel;
      dc.addEventListener('bufferedamountlow', onLow);
      dc.addEventListener('close', onClose);
      dc.addEventListener('error', onClose);

      // Safety check in case a mobile browser skips firing bufferedamountlow after crossing threshold.
      const poll = setInterval(() => {
        if (dc.readyState !== 'open') {
          onClose();
        } else if (dc.bufferedAmount <= LOW_WATER_MARK) {
          finish(resolve);
        }
      }, 250);

      if (dc.bufferedAmount <= LOW_WATER_MARK) {
        finish(resolve);
      }
    });
  }

  private waitForAck(id: string): Promise<{ ok: true; bytes: number } | { ok: false; reason: string }> {
    return new Promise((resolve, reject) => {
      this.pendingAckId = id;
      this.pendingAck = { resolve, reject };
    });
  }

  private sendJson(msg: FileControlMessage): void {
    if (!this.channel || this.channel.readyState !== 'open') {
      throw new Error('Data channel is not open.');
    }
    this.channel.send(JSON.stringify(msg));
  }

  private hasActiveTransfer(): boolean {
    return this.isSending || this.incoming !== null;
  }

  private async ensureWakeLock(): Promise<void> {
    if (this.disposed || this.wakeLock) return;
    const wakeLockApi = (navigator as Partial<Pick<Navigator, 'wakeLock'>>).wakeLock;
    if (!wakeLockApi || typeof wakeLockApi.request !== 'function') {
      if (!this.wakeLockNotifiedUnsupported) {
        this.wakeLockNotifiedUnsupported = true;
        this.onLog('info', 'Screen Wake Lock not supported by this browser (ignored)');
      }
      return;
    }

    try {
      const sentinel = await wakeLockApi.request('screen');
      if (this.disposed || !this.hasActiveTransfer()) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.wakeLock = sentinel;
      this.onLog('info', 'Acquired screen wake lock for transfer');
    } catch {
      // Silently ignore wake lock denials (e.g. Low Power Mode or background tab)
    }
  }

  private async releaseWakeLockIfIdle(): Promise<void> {
    if (!this.hasActiveTransfer()) {
      await this.releaseWakeLock();
    }
  }

  private async releaseWakeLock(): Promise<void> {
    if (!this.wakeLock) return;
    const sentinel = this.wakeLock;
    this.wakeLock = null;
    try {
      if (!sentinel.released) {
        await sentinel.release();
        this.onLog('info', 'Released screen wake lock');
      }
    } catch {
      // Ignore release errors
    }
  }

  private updateItem(id: string, patch: Partial<TransferItem>): void {
    this.items = this.items.map((item) => (item.id === id ? { ...item, ...patch } : item));
    this.emitItems();
  }

  private emitItems(): void {
    this.onItemsChange([...this.items]);
  }

  dispose(): void {
    this.disposed = true;
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this.handleDisconnect('Session ended.');
    for (const item of this.items) {
      if (item.url) {
        URL.revokeObjectURL(item.url);
      }
    }
    this.items = [];
    this.onItemsChange([]);
  }
}
