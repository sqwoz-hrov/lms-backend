import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { GetInterviewTranscriptionDto } from './get-interview-transcription.dto';

export class DeleteInterviewTranscriptionCueDto extends GetInterviewTranscriptionDto {
	@ApiProperty({ description: 'Номер реплики в файле транскрибации' })
	@Type(() => Number)
	@IsInt()
	@Min(1)
	@Max(Number.MAX_SAFE_INTEGER)
	line_id: number;
}
