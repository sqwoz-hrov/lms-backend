import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { rm } from 'fs/promises';
import type { RequestWithFile } from '../../../common/interface/request-with-files.interface';
import { ChunkUploadService } from '../../services/chunk-upload.service';
import { VideoRepository } from '../../video.repoistory';
import { calcOffsetFromRanges } from '../../utils/calc-offset-from-ranges';
import { hasConflictingOverlap } from '../../utils/has-conflicting-overlap';
import { isRangeAlreadyCovered } from '../../utils/is-range-already-covered';
import { mergeRanges } from '../../utils/merge-ranges';
import { allocateTmpPath } from '../../utils/allocate-tmp-path';
import type { UploadedRange, Video } from '../../video.entity';
import { WorkflowRunnerService } from '../../services/workflow-runner.service';
import type { VideoResponseDto } from '../../dto/base-video.dto';
import { VideoUploadActivityService } from '../../services/video-upload-activity.service';

export type UploadExecuteInput = {
	userId: string;
	sessionId?: string;
	file: RequestWithFile['parsed-file'];
	chunk: {
		range: { start: number; end: number };
		totalSize: number;
		length: number;
		chunkSize?: number;
	};
};

export type UploadExecuteResult = {
	sessionId: string;
	offset: number;
	totalSize: number;
	isComplete: boolean;
	location?: string;
	video?: VideoResponseDto;
};

@Injectable()
export class UploadVideoUsecase {
	private readonly logger = new Logger(UploadVideoUsecase.name);

	constructor(
		private readonly chunks: ChunkUploadService,
		private readonly videoRepo: VideoRepository,
		private readonly runner: WorkflowRunnerService,
		private readonly activity: VideoUploadActivityService,
	) {}

	async execute(input: UploadExecuteInput): Promise<UploadExecuteResult> {
		let video: Video | undefined;
		let newTmpPath: string | undefined;
		let merged: UploadedRange[] | undefined;
		const controller = new AbortController();
		const signal = controller.signal;
		signal.addEventListener('abort', input.file.abort, { once: true });
		let release = input.sessionId ? this.activity.track(input.sessionId, controller) : undefined;
		try {
			if (input.sessionId) {
				video = await this.videoRepo.findById(input.sessionId);
				if (!video || video.user_id !== input.userId) throw new BadRequestException('Video upload not found');
				if (video.phase === 'failed') throw new ConflictException('Video upload failed');
			}
			await input.file.metadataPromise;
			signal.throwIfAborted();
			const filename = input.file.filename;
			if (!filename) throw new BadRequestException('Filename is required');

			if (!video) {
				newTmpPath = allocateTmpPath();
				const chunkSize = String(
					input.chunk.chunkSize ?? Math.min(64 * 1024 * 1024, Math.max(1 * 1024 * 1024, input.chunk.length)),
				);
				video = await this.videoRepo.save({
					user_id: input.userId,
					filename,
					total_size: String(input.chunk.totalSize),
					chunk_size: chunkSize,
					tmp_path: newTmpPath,
					phase: 'receiving',
				});
				release = this.activity.track(video.id, controller);
			}
			merged = await this.receiveChunk(input, video);
			signal.throwIfAborted();
		} catch (error) {
			if (newTmpPath && !signal.aborted) {
				await rm(newTmpPath, { force: true }).catch(err => this.logger.error('Failed to remove partial upload', err));
				if (video) {
					await this.videoRepo.deleteById(video.id).catch(err => {
						this.logger.error('Failed to remove upload session', err);
					});
				}
			}
			throw error;
		} finally {
			release?.();
			signal.removeEventListener('abort', input.file.abort);
		}

		const videoId = video.id;
		const nextOffset = calcOffsetFromRanges(merged ?? video.uploaded_ranges);
		if (merged) {
			const updated = await this.videoRepo.advanceProgress(videoId, nextOffset, merged);
			if (!updated) throw new ConflictException('Video upload is no longer receiving chunks');
			video = updated;
		}
		const base = this.baseResult(videoId, video, nextOffset);
		if (!base.isComplete) return base;

		if (merged) this.safeAdvance(videoId);
		const fresh = (await this.videoRepo.findById(videoId)) ?? video;
		return {
			...base,
			video: fresh,
			location: fresh.phase === 'completed' ? `/videos/${videoId}` : `/videos/uploads/${videoId}`,
		};
	}

	private async receiveChunk(input: UploadExecuteInput, video: Video): Promise<UploadedRange[] | undefined> {
		if (video.total_size !== String(input.chunk.totalSize)) {
			throw new BadRequestException('Total size mismatch');
		}
		const { start, end } = input.chunk.range;
		if (isRangeAlreadyCovered(video.uploaded_ranges, start, end)) {
			input.file.stream.resume();
			await input.file.formParsePromise;
			return;
		}
		if (video.phase !== 'receiving') throw new ConflictException('Video upload is no longer receiving chunks');
		if (hasConflictingOverlap(video.uploaded_ranges, start, end)) {
			throw new ConflictException('Range overlaps existing data');
		}

		await this.chunks.writeChunkAt({
			body: input.file.stream,
			tmpPath: video.tmp_path,
			start,
			end,
			totalSize: Number(video.total_size),
			length: input.chunk.length,
		});
		await input.file.formParsePromise;
		return mergeRanges([...video.uploaded_ranges, { start, end }]);
	}

	async getStatus(sessionId: string) {
		const s = await this.videoRepo.findById(sessionId);
		if (!s) throw new NotFoundException('Upload session not found');
		return {
			sessionId: s.id,
			phase: s.phase,
			offset: s.upload_offset,
			total_size: s.total_size,
			ranges: s.uploaded_ranges,
		};
	}

	private baseResult(videoId: string, video: Video, nextOffset: number): UploadExecuteResult {
		return {
			sessionId: videoId,
			offset: nextOffset,
			totalSize: Number(video.total_size),
			isComplete: String(nextOffset) === video.total_size,
			location: `/videos/uploads/${videoId}`,
		};
	}

	private safeAdvance(videoId: string) {
		this.runner.advance(videoId).catch(e => {
			this.logger.error(`advance() failed for ${videoId}: ${(e as Error).message}`);
		});
	}
}
