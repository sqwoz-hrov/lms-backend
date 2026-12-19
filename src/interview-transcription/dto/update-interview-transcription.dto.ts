import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Max, Min } from 'class-validator';

export class UpdateInterviewTranscriptionDto {
	@ApiProperty({ description: 'Номер реплики в файле транскрибации' })
	@IsInt()
	@Min(1)
	@Max(Number.MAX_SAFE_INTEGER)
	line_id: number;

	@ApiProperty({ description: 'Обновлённый текст реплики без метки говорящего' })
	@IsString()
	@IsNotEmpty()
	content: string;
}
