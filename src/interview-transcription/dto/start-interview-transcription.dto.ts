import { ApiProperty, PartialType } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

import { RenameInterviewTranscriptionDto } from './rename-interview-transcription.dto';

export class StartInterviewTranscriptionDto extends PartialType(RenameInterviewTranscriptionDto) {
	@ApiProperty()
	@IsUUID()
	video_id: string;
}
