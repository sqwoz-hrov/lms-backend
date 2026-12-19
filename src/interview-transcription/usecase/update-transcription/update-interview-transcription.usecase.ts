import { S3ServiceException } from '@aws-sdk/client-s3';
import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import { UsecaseInterface } from '../../../common/interface/usecase.interface';
import { UserWithSubscriptionTier } from '../../../user/user.entity';
import { InterviewTranscriptionResponseDto } from '../../dto/interview-transcription-response.dto';
import { UpdateInterviewTranscriptionDto } from '../../dto/update-interview-transcription.dto';
import { GetInterviewTranscriptionDto } from '../../dto/get-interview-transcription.dto';
import { InterviewTranscriptionRepository } from '../../interview-transcription.repository';
import { S3PresignedUrlBucket, S3VideoStorageAdapter } from '../../../video/adapters/s3-video-storage.adapter';
import { deleteSrtCue, replaceSrtCueText } from '../../utils/srt-cues';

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
		return await this.changeCue(params.transcription_id, user, content =>
			replaceSrtCueText(content, body.line_id, body.content),
		);
	}

	async deleteCue(
		id: string,
		lineId: number,
		user: UserWithSubscriptionTier,
	): Promise<InterviewTranscriptionResponseDto> {
		return await this.changeCue(id, user, content => deleteSrtCue(content, lineId));
	}

	private async changeCue(
		id: string,
		user: UserWithSubscriptionTier,
		changeContent: (content: string) => string,
	): Promise<InterviewTranscriptionResponseDto> {
		const transcription = await this.findOwnedTranscription(id, user);
		if (transcription.status !== 'done' || !transcription.s3_transcription_key) {
			throw new BadRequestException('Редактировать можно только готовую транскрибацию');
		}

		const key = transcription.s3_transcription_key;
		const { content, eTag } = await this.s3VideoStorageAdapter.getTranscriptionContent(key);
		const editedContent = changeContent(content);

		const transcription_url = await this.s3VideoStorageAdapter.getPresignedUrl(key, {
			asAttachmentName: this.extractFileName(key),
			responseContentType: 'text/plain; charset=utf-8',
			bucket: S3PresignedUrlBucket.TRANSCRIPTION_AUDIO,
		});

		try {
			await this.s3VideoStorageAdapter.saveTranscriptionContent(key, editedContent, eTag);
		} catch (error) {
			if (error instanceof S3ServiceException && [409, 412].includes(error.$metadata.httpStatusCode ?? 0)) {
				throw new ConflictException('Текст изменился. Обновите страницу и попробуйте ещё раз');
			}
			throw error;
		}

		const updated = await this.transcriptionRepository.touch(transcription.id);
		if (!updated) {
			throw new NotFoundException('Транскрибация не найдена');
		}

		return {
			...transcription,
			...updated,
			video: transcription.video,
			transcription_url,
		};
	}

	async rename(id: string, name: string, user: UserWithSubscriptionTier): Promise<void> {
		await this.findOwnedTranscription(id, user);
		const updated = await this.transcriptionRepository.updateName(id, name || null);
		if (!updated) {
			throw new NotFoundException('Транскрибация не найдена');
		}
	}

	private async findOwnedTranscription(id: string, user: UserWithSubscriptionTier) {
		if (user.role !== 'admin') {
			throw new ForbiddenException('Только администратор может редактировать транскрибации');
		}

		const transcription = await this.transcriptionRepository.findByIdWithVideo(id);
		if (!transcription) {
			throw new NotFoundException('Транскрибация не найдена');
		}

		if (transcription.video.user_id !== user.id) {
			throw new ForbiddenException('Вы можете редактировать только свои транскрибации');
		}

		return transcription;
	}

	private extractFileName(key: string): string {
		const parts = key.split('/').filter(Boolean);
		return parts.length > 0 ? parts[parts.length - 1] : 'transcription.json';
	}
}
