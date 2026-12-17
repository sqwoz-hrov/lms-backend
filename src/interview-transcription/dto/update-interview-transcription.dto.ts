import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsString, Min } from 'class-validator';

export class UpdateInterviewTranscriptionDto {
	@ApiProperty({ description: 'Номер реплики в файле транскрибации' })
	@IsInt()
	@Min(1)
	line_id: number;

	@ApiProperty({ description: 'Обновлённый текст реплики без метки говорящего' })
	@IsString()
	@IsNotEmpty()
	content: string;
}
