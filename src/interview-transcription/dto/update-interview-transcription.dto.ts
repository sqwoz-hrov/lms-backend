import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class UpdateInterviewTranscriptionDto {
	@ApiProperty({ description: 'Обновлённый текст транскрибации' })
	@IsString()
	@IsNotEmpty()
	content: string;
}
