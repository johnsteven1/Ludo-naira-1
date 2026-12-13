import crypto from 'node:crypto';

export const MAX_JPEG_FRAME_BYTES = 1_500_000; // 1.5 MB per frame ceiling

export interface ParsedJpegInfo {
  width: number | null;
  height: number | null;
  byteLength: number;
  sha256: string;
}

export interface StoredFrameSnapshot {
  userId: string;
  sessionId: string;
  deviceId: string;
  platform: 'android' | 'ios' | 'browser' | 'camera';
  seq: number;
  capturedAt: number;
  receivedAt: number;
  width: number | null;
  height: number | null;
  byteLength: number;
  sha256: string;
  jpegBuffer: Buffer;
  base64DataUrl: string;
}

export interface StreamMetricsSnapshot {
  fps: number;
  kbps: number;
  lastSeq: number;
  lastFrameAt: number | null;
  width: number | null;
  height: number | null;
  duplicateCount: number;
}

/**
 * Validates raw JPEG magic bytes (SOI 0xFF 0xD8, EOI 0xFF 0xD9) and parses SOF dimensions.
 */
export function validateAndInspectJpeg(buffer: Buffer): ParsedJpegInfo {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw new Error('Frame payload is empty or too small to be a valid JPEG');
  }
  if (buffer.length > MAX_JPEG_FRAME_BYTES) {
    throw new Error(`JPEG frame exceeds maximum size (${MAX_JPEG_FRAME_BYTES} bytes)`);
  }
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw new Error('Invalid JPEG header: missing SOI marker');
  }
  if (buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) {
    throw new Error('Truncated JPEG payload: missing EOI marker');
  }

  let width: number | null = null;
  let height: number | null = null;

  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    // Skip padding 0xFF bytes
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Standalone markers (RST, SOI, EOI, TEM)
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset += 2;
      continue;
    }
    // Start of Scan -> image data begins
    if (marker === 0xda) break;

    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) break;

    // SOF0 (0xC0) or SOF2 (0xC2) carry height/width
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 9 <= buffer.length) {
        height = buffer.readUInt16BE(offset + 5);
        width = buffer.readUInt16BE(offset + 7);
      }
      break;
    }

    offset += 2 + segmentLength;
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    width,
    height,
    byteLength: buffer.length,
    sha256,
  };
}

export class IsolatedFrameBuffer {
  private readonly latestFrames = new Map<string, StoredFrameSnapshot>();
  private readonly rollingTimestamps = new Map<string, { ts: number; bytes: number }[]>();
  private readonly duplicateCounts = new Map<string, number>();

  public ingestFrame(input: {
    userId: string;
    sessionId: string;
    deviceId: string;
    platform: 'android' | 'ios' | 'browser' | 'camera';
    seq: number;
    capturedAt: number;
    jpegBuffer: Buffer;
    reportedWidth?: number;
    reportedHeight?: number;
  }): {
    accepted: boolean;
    isDuplicate: boolean;
    snapshot: StoredFrameSnapshot;
    metrics: StreamMetricsSnapshot;
  } {
    const info = validateAndInspectJpeg(input.jpegBuffer);
    const now = Date.now();
    const previous = this.latestFrames.get(input.userId);

    const width = info.width ?? (typeof input.reportedWidth === 'number' ? input.reportedWidth : null);
    const height = info.height ?? (typeof input.reportedHeight === 'number' ? input.reportedHeight : null);

    if (previous && previous.sha256 === info.sha256 && previous.sessionId === input.sessionId) {
      const nextDup = (this.duplicateCounts.get(input.userId) ?? 0) + 1;
      this.duplicateCounts.set(input.userId, nextDup);
      return {
        accepted: false,
        isDuplicate: true,
        snapshot: previous,
        metrics: this.getMetrics(input.userId),
      };
    }

    const base64DataUrl = `data:image/jpeg;base64,${input.jpegBuffer.toString('base64')}`;
    const snapshot: StoredFrameSnapshot = {
      userId: input.userId,
      sessionId: input.sessionId,
      deviceId: input.deviceId,
      platform: input.platform,
      seq: input.seq,
      capturedAt: input.capturedAt,
      receivedAt: now,
      width,
      height,
      byteLength: info.byteLength,
      sha256: info.sha256,
      jpegBuffer: input.jpegBuffer,
      base64DataUrl,
    };

    this.latestFrames.set(input.userId, snapshot);

    const window = this.rollingTimestamps.get(input.userId) ?? [];
    window.push({ ts: now, bytes: info.byteLength });
    const cutoff = now - 5000;
    const pruned = window.filter((entry) => entry.ts >= cutoff);
    this.rollingTimestamps.set(input.userId, pruned);

    return {
      accepted: true,
      isDuplicate: false,
      snapshot,
      metrics: this.getMetrics(input.userId),
    };
  }

  public getLatestFrame(userId: string): StoredFrameSnapshot | null {
    return this.latestFrames.get(userId) ?? null;
  }

  public clearUserFrames(userId: string): void {
    this.latestFrames.delete(userId);
    this.rollingTimestamps.delete(userId);
    this.duplicateCounts.delete(userId);
  }

  public getMetrics(userId: string): StreamMetricsSnapshot {
    const latest = this.latestFrames.get(userId);
    const now = Date.now();
    const cutoff = now - 5000;
    const window = (this.rollingTimestamps.get(userId) ?? []).filter((w) => w.ts >= cutoff);

    const totalBytes = window.reduce((sum, item) => sum + item.bytes, 0);
    const fps = window.length > 0 ? Number((window.length / 5).toFixed(2)) : 0;
    const kbps = totalBytes > 0 ? Number(((totalBytes * 8) / 1000 / 5).toFixed(1)) : 0;

    return {
      fps,
      kbps,
      lastSeq: latest?.seq ?? 0,
      lastFrameAt: latest?.receivedAt ?? null,
      width: latest?.width ?? null,
      height: latest?.height ?? null,
      duplicateCount: this.duplicateCounts.get(userId) ?? 0,
    };
  }
}
