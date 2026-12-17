import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import { Readable, Writable } from 'stream';
import { S3VideoStorageAdapter } from '../adapters/s3-video-storage.adapter';
import { buildTranscriptionAudioStorageKey } from '../utils/transcription-audio-key';

export type UploadLocalFileInput = {
	localPath: string;
	filename: string;
	contentType: string;
	contentLength: number;
	checksumBase64?: string;
	metadata?: Record<string, string>;
	signal?: AbortSignal;
};

export type UploadLocalFileResult = {
	storageKey: string;
	coldStorageKey?: string;
	deduplicated?: boolean;
};

@Injectable()
export class VideoStorageService {
	private readonly logger = new Logger(VideoStorageService.name);

	constructor(private readonly s3Storage: S3VideoStorageAdapter) {}

	public async findOrUploadByChecksum(
		input: UploadLocalFileInput & { checksumBase64: string },
	): Promise<UploadLocalFileResult> {
		const hashHex = base64ToHex(input.checksumBase64);

		const { hotKey, coldKey } = buildNormalizedKeys({
			filename: input.filename,
			hashHex,
		});

		const signal = input.signal;
		const head = await this.s3Storage.headHotObject({ key: hotKey, signal }).catch(() => null);
		signal?.throwIfAborted();
		if (head?.exists) {
			return {
				storageKey: hotKey,
				coldStorageKey: undefined,
				deduplicated: true,
			};
		}

		const rsHot = fs.createReadStream(input.localPath, { highWaterMark: 1024 * 1024, signal });
		const rsCold = fs.createReadStream(input.localPath, { highWaterMark: 1024 * 1024, signal });

		const hotUpload = this.s3Storage.uploadStreamToHot({
			key: hotKey,
			stream: rsHot,
			contentType: input.contentType,
			contentLength: input.contentLength,
			checksumBase64: input.checksumBase64,
			metadata: input.metadata,
			signal,
		});

		const coldUpload = this.s3Storage.uploadStreamToCold({
			key: coldKey,
			stream: rsCold,
			contentType: input.contentType,
			contentLength: input.contentLength,
			checksumBase64: input.checksumBase64,
			metadata: input.metadata,
			signal,
		});

		try {
			const [hotRes] = await Promise.all([hotUpload, coldUpload]);

			return {
				storageKey: hotRes.storageKey ?? hotKey,
				coldStorageKey: coldKey,
				deduplicated: false,
			};
		} catch (err) {
			this.logger.error('Parallel S3 upload failed', err as Error);
			this.closeStreamSafely(rsHot, 'rsHot');
			this.closeStreamSafely(rsCold, 'rsCold');
			throw err;
		}
	}

	public async uploadTranscriptionAudio(input: {
		videoId: string;
		localPath: string;
		metadata?: Record<string, string>;
		signal?: AbortSignal;
	}): Promise<{ storageKey: string }> {
		const key = buildTranscriptionAudioStorageKey(input.videoId);
		input.signal?.throwIfAborted();
		const contentLength = fs.statSync(input.localPath).size;
		const stream = fs.createReadStream(input.localPath, { highWaterMark: 1024 * 1024, signal: input.signal });

		try {
			return await this.s3Storage.uploadStreamToTranscriptionAudio({
				key,
				stream,
				contentType: 'audio/wav',
				contentLength,
				metadata: input.metadata,
				signal: input.signal,
			});
		} catch (err) {
			this.logger.error(`Failed to upload transcription audio for video ${input.videoId}`, err as Error);
			this.closeStreamSafely(stream, 'transcriptionAudioStream');
			throw err;
		}
	}

	private closeStreamSafely(stream: Readable | Writable | null | undefined, label: string): boolean {
		if (!stream) return false;
		try {
			const anyStream = stream;
			const destroyed = Boolean(anyStream.destroyed);
			if (!destroyed) {
				stream.destroy();
				this.logger.debug(`Stream ${label} destroyed during cleanup`);
				return true;
			}
			return false;
		} catch (e) {
			this.logger.warn(`Failed to destroy stream ${label}: ${(e as Error).message}`);
			return false;
		}
	}
}

function buildNormalizedKeys(args: { filename: string; hashHex: string }) {
	const safeName = sanitizeName(args.filename);
	const base = 'videos/by-hash';
	const hotKey = `${base}/${args.hashHex}/${safeName}`;
	const coldKey = `${base}/${args.hashHex}/${safeName}`;
	return { hotKey, coldKey };
}

function sanitizeName(s: string): string {
	const stripped = s.replace(/[/\\]+/g, '_').replace(/\.\.+/g, '.');
	const normalized = stripped
		.replace(/[^\w.-]+/g, '_')
		.replace(/_+/g, '_')
		.replace(/^_+|_+$/g, '');
	return normalized.toLowerCase();
}

function base64ToHex(b64: string): string {
	return Buffer.from(b64, 'base64').toString('hex');
}
