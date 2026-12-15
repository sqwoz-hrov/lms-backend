import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { UsecaseInterface } from '../../../common/interface/usecase.interface';
import { UserWithSubscriptionTier } from '../../../user/user.entity';
import { InterviewTranscriptionResponseDto } from '../../dto/interview-transcription-response.dto';
import { UpdateInterviewTranscriptionDto } from '../../dto/update-interview-transcription.dto';
import { GetInterviewTranscriptionDto } from '../../dto/get-interview-transcription.dto';
import { InterviewTranscriptionRepository } from '../../interview-transcription.repository';
import { S3PresignedUrlBucket, S3VideoStorageAdapter } from '../../../video/adapters/s3-video-storage.adapter';

@Injectable()
export class UpdateInterviewTranscriptionUsecase implements UsecaseInterface {
	constructor(
		private readonly transcriptionRepository: InterviewTranscriptionRepository,
		private readonly s3VideoStorageAdapter: S3VideoStorageAdapter,
	) {}

	async execute({
		params,
		body,
		user,
	}: {
		params: GetInterviewTranscriptionDto;
		body: UpdateInterviewTranscriptionDto;
		user: UserWithSubscriptionTier;
	}): Promise<InterviewTranscriptionResponseDto> {
		if (user.role !== 'admin') {
			throw new ForbiddenException('Только администратор может редактировать транскрибации');
		}

		const transcription = await this.transcriptionRepository.findByIdWithVideo(params.transcription_id);
		if (!transcription) {
			throw new NotFoundException('Транскрибация не найдена');
		}

		if (transcription.video.user_id !== user.id) {
			throw new ForbiddenException('Вы можете редактировать только свои транскрибации');
		}

		if (transcription.status !== 'done' || !transcription.s3_transcription_key) {
			throw new BadRequestException('Редактировать можно только готовую транскрибацию');
		}

		await this.s3VideoStorageAdapter.saveTranscriptionContent(transcription.s3_transcription_key, body.content);

		const updated = await this.transcriptionRepository.touch(transcription.id);
		if (!updated) {
			throw new NotFoundException('Транскрибация не найдена');
		}

		const transcription_url = await this.s3VideoStorageAdapter.getPresignedUrl(transcription.s3_transcription_key, {
			asAttachmentName: this.extractFileName(transcription.s3_transcription_key),
			responseContentType: 'application/json',
			bucket: S3PresignedUrlBucket.TRANSCRIPTION_AUDIO,
		});

		return {
			...transcription,
			...updated,
			video: transcription.video,
			transcription_url,
		};
	}

	private extractFileName(key: string): string {
		const parts = key.split('/').filter(Boolean);
		return parts.length > 0 ? parts[parts.length - 1] : 'transcription.json';
	}
}
