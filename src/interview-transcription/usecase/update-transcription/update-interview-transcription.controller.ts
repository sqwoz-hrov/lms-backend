import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Patch, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RequestWithUser } from '../../../common/interface/request-with-user.interface';
import { Roles } from '../../../common/nest/decorators/roles.decorator';
import { Route } from '../../../common/nest/decorators/route.decorator';
import { InterviewTranscriptionResponseDto } from '../../dto/interview-transcription-response.dto';
import { DeleteInterviewTranscriptionCueDto } from '../../dto/delete-interview-transcription-cue.dto';
import { GetInterviewTranscriptionDto } from '../../dto/get-interview-transcription.dto';
import { RenameInterviewTranscriptionDto } from '../../dto/rename-interview-transcription.dto';
import { UpdateInterviewTranscriptionDto } from '../../dto/update-interview-transcription.dto';
import { UpdateInterviewTranscriptionUsecase } from './update-interview-transcription.usecase';

@ApiTags('Interview Transcriptions')
@Controller('interview-transcriptions')
@Roles('admin')
export class UpdateInterviewTranscriptionController {
	constructor(private readonly usecase: UpdateInterviewTranscriptionUsecase) {}

	@Route({
		summary: 'Обновляет текст транскрибации интервью',
		responseType: InterviewTranscriptionResponseDto,
		requestBodyType: UpdateInterviewTranscriptionDto,
		possibleErrors: [
			{
				status: HttpStatus.BAD_REQUEST,
				description: 'Транскрибация еще не готова к редактированию',
			},
			{
				status: HttpStatus.FORBIDDEN,
				description: 'Редактировать можно только свои транскрибации',
			},
			{
				status: HttpStatus.NOT_FOUND,
				description: 'Транскрибация не найдена',
			},
		],
	})
	@Put(':transcription_id')
	@HttpCode(HttpStatus.OK)
	async update(
		@Param() params: GetInterviewTranscriptionDto,
		@Body() body: UpdateInterviewTranscriptionDto,
		@Req() req: RequestWithUser,
	): Promise<InterviewTranscriptionResponseDto> {
		return await this.usecase.execute({ params, body, user: req.user });
	}

	@Route({
		summary: 'Удаляет реплику из транскрибации интервью',
		responseType: InterviewTranscriptionResponseDto,
	})
	@Delete(':transcription_id/cues/:line_id')
	@HttpCode(HttpStatus.OK)
	async deleteCue(
		@Param() params: DeleteInterviewTranscriptionCueDto,
		@Req() req: RequestWithUser,
	): Promise<InterviewTranscriptionResponseDto> {
		return await this.usecase.deleteCue(params.transcription_id, params.line_id, req.user);
	}

	@Route({
		summary: 'Изменяет название транскрибации интервью',
		requestBodyType: RenameInterviewTranscriptionDto,
	})
	@Patch(':transcription_id/name')
	@HttpCode(HttpStatus.NO_CONTENT)
	async rename(
		@Param() params: GetInterviewTranscriptionDto,
		@Body() body: RenameInterviewTranscriptionDto,
		@Req() req: RequestWithUser,
	): Promise<void> {
		await this.usecase.rename(params.transcription_id, body.name, req.user);
	}
}
