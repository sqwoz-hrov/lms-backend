import {
	GetObjectCommand,
	HeadObjectCommand,
	PutObjectCommand,
	S3Client,
	S3ServiceException,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { s3Config } from '../../config';
import { IS3VideoStorageAdapter, UploadStreamInput, UploadStreamResult } from '../ports/video-storage.adapter';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export enum S3PresignedUrlBucket {
	VIDEOS_HOT,
	TRANSCRIPTION_AUDIO,
}

@Injectable()
export class S3VideoStorageAdapter implements IS3VideoStorageAdapter {
	private readonly logger = new Logger(S3VideoStorageAdapter.name);
	private readonly s3Client: S3Client;

	constructor(
		@Inject(s3Config.KEY)
		private readonly config: ConfigType<typeof s3Config>,
	) {
		this.s3Client = new S3Client({
			region: this.config.region,
			endpoint: this.config.endpoint,
			credentials: {
				accessKeyId: this.config.accessKeyId,
				secretAccessKey: this.config.secretAccessKey,
			},
		});
	}

	async headHotObject({
		key,
		signal,
	}: {
		key: string;
		signal?: AbortSignal;
	}): Promise<{ exists: boolean; eTag?: string; size?: number; metadata?: Record<string, string> }> {
		try {
			const res = await this.s3Client.send(
				new HeadObjectCommand({
					Bucket: this.config.videosHotBucketName,
					Key: key,
				}),
				{ abortSignal: signal },
			);

			this.logger.log(`HEAD hot video OK: ${key}`);
			return {
				exists: true,
				eTag: res.ETag ?? undefined,
				size: typeof res.ContentLength === 'number' ? res.ContentLength : Number(res.ContentLength ?? 0),
				metadata: (res.Metadata as Record<string, string>) ?? undefined,
			};
		} catch (error) {
			if (error instanceof S3ServiceException) {
				const code = error.$metadata?.httpStatusCode;
				if (code === 404 || code === 403) return { exists: false };
			}
			throw error;
		}
	}

	async uploadStreamToCold(input: UploadStreamInput): Promise<UploadStreamResult> {
		const upload = new Upload({
			client: this.s3Client,
			params: {
				Bucket: this.config.videosColdBucketName,
				Key: input.key,
				Body: input.stream,
				Metadata: input.metadata,
				ACL: 'private',
				ContentType: input.contentType,
			},
		});

		try {
			const result = await this.finishUpload(upload, input.signal);
			this.logger.log(`Video uploaded to COLD: ${input.key}`);
			return { storageKey: result.Key ?? input.key };
		} catch (error) {
			this.logger.error('Error uploading video to COLD S3:', error);
			throw new Error('Failed to upload video to S3 (cold)');
		}
	}

	async uploadStreamToHot(input: UploadStreamInput): Promise<UploadStreamResult> {
		const upload = new Upload({
			client: this.s3Client,
			params: {
				Bucket: this.config.videosHotBucketName,
				Key: input.key,
				Body: input.stream,
				Metadata: input.metadata,
				ACL: 'private',
				ContentType: input.contentType,
			},
		});

		try {
			const result = await this.finishUpload(upload, input.signal);
			this.logger.log(`Video uploaded to HOT: ${input.key}`);
			return { storageKey: result.Key ?? input.key };
		} catch (error) {
			this.logger.error('Error uploading video to HOT S3:', error);
			throw new Error('Failed to upload video to S3 (hot)');
		}
	}

	async uploadStreamToTranscriptionAudio(input: UploadStreamInput): Promise<UploadStreamResult> {
		const upload = new Upload({
			client: this.s3Client,
			params: {
				Bucket: this.config.transcriptionAudioBucketName,
				Key: input.key,
				Body: input.stream,
				Metadata: input.metadata,
				ACL: 'private',
				ContentType: input.contentType,
			},
		});

		try {
			const result = await this.finishUpload(upload, input.signal);
			this.logger.log(`Transcription audio uploaded: ${input.key}`);
			return { storageKey: result.Key ?? input.key };
		} catch (error) {
			this.logger.error('Error uploading transcription audio to S3:', error);
			throw new Error('Failed to upload transcription audio to S3');
		}
	}

	private async finishUpload(upload: Upload, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const abort = () => void upload.abort();
		signal?.addEventListener('abort', abort, { once: true });
		try {
			return await upload.done();
		} finally {
			signal?.removeEventListener('abort', abort);
		}
	}

	async getPresignedUrl(
		key: string,
		opts?: {
			expiresInSeconds?: number;
			asAttachmentName?: string;
			responseContentType?: string;
			bucket?: S3PresignedUrlBucket;
		},
	): Promise<string> {
		const expiresIn = opts?.expiresInSeconds ?? 3600 * 3; // 3 hours
		const bucketName = this.resolvePresignedUrlBucketName(opts?.bucket ?? S3PresignedUrlBucket.VIDEOS_HOT);

		const responseContentDisposition = opts?.asAttachmentName
			? `attachment; filename="${encodeURIComponent(opts.asAttachmentName)}"`
			: undefined;

		try {
			const cmd = new GetObjectCommand({
				Bucket: bucketName,
				Key: key,
				ResponseContentDisposition: responseContentDisposition,
				ResponseContentType: opts?.responseContentType,
			});

			const url = await getSignedUrl(this.s3Client, cmd, { expiresIn });
			this.logger.log(
				`Issued presigned URL for bucket=${opts?.bucket ?? S3PresignedUrlBucket.VIDEOS_HOT}: ${key} (exp=${expiresIn}s)`,
			);
			return url;
		} catch (error) {
			this.logger.error(`Error creating presigned URL for ${key}:`, error as Error);
			throw new Error('Failed to create presigned URL');
		}
	}

	async getTranscriptionContent(key: string): Promise<{ content: string; eTag: string }> {
		const res = await this.s3Client.send(
			new GetObjectCommand({
				Bucket: this.config.transcriptionAudioBucketName,
				Key: key,
			}),
		);

		if (!res.Body || !res.ETag) {
			throw new Error('Missing S3 transcription content or ETag');
		}

		return { content: Buffer.from(await res.Body.transformToByteArray()).toString('utf8'), eTag: res.ETag };
	}

	async saveTranscriptionContent(key: string, content: string, eTag?: string): Promise<void> {
		await this.s3Client.send(
			new PutObjectCommand({
				Bucket: this.config.transcriptionAudioBucketName,
				Key: key,
				Body: content,
				ContentType: 'text/plain; charset=utf-8',
				IfMatch: eTag,
			}),
		);
		this.logger.log(`Transcription content updated: ${key}`);
	}

	private resolvePresignedUrlBucketName(bucket: S3PresignedUrlBucket): string {
		switch (bucket) {
			case S3PresignedUrlBucket.TRANSCRIPTION_AUDIO:
				return this.config.transcriptionAudioBucketName;
			case S3PresignedUrlBucket.VIDEOS_HOT:
			default:
				return this.config.videosHotBucketName;
		}
	}
}
