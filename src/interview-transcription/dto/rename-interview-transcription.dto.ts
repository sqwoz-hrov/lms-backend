import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength } from 'class-validator';

export class RenameInterviewTranscriptionDto {
	@ApiProperty({ description: 'Название транскрибации. Пустая строка восстанавливает имя видео', maxLength: 200 })
	@Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
	@IsString()
	@MaxLength(200)
	@Matches(/^[^\r\n\0]*$/)
	name: string;
}
