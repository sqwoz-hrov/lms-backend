import { BadRequestException } from '@nestjs/common';

const cueHeader =
	/^(\uFEFF?[\t ]*(\d+)[\t ]*\r?\n[\t ]*\d+:\d{2}:\d{2}[,.]\d+\s+-->\s+\d+:\d{2}:\d{2}[,.]\d+[^\r\n]*)(\r?\n)/;
const speakerPrefix = /^[\t ]*SPEAKER_\d+:[\t ]*/;

export function replaceSrtCueText(raw: string, lineId: number, input: string): string {
	const text = input.trim();
	if (!text || /\r(?!\n)|\n[^\S\r\n]*\r?\n/.test(text)) {
		throw new BadRequestException('Текст реплики не может быть пустым или содержать пустые строки');
	}

	// Retain the separators and the exact headers from the stored file.
	const blocks = raw.split(/(\r?\n(?:[^\S\r\n]*\r?\n)+)/);
	let matchingIndex = -1;
	for (let index = 0; index < blocks.length; index += 2) {
		const match = cueHeader.exec(blocks[index]);
		if (!match || Number(match[2]) !== lineId) continue;
		if (matchingIndex !== -1) {
			throw new BadRequestException('Номер реплики повторяется в файле транскрибации');
		}
		matchingIndex = index;

		const [, header, , newline] = match;
		const originalText = blocks[index].slice(match[0].length);
		const prefix = speakerPrefix.exec(originalText)?.[0] ?? '';
		if (!prefix && speakerPrefix.test(text)) {
			throw new BadRequestException('Не добавляйте метку говорящего в текст реплики');
		}
		const trailingNewline = /\r?\n$/.exec(originalText)?.[0] ?? '';
		blocks[index] = header + newline + prefix + text.replace(/\r?\n/g, newline) + trailingNewline;
	}

	if (matchingIndex === -1) {
		throw new BadRequestException('Реплика не найдена в файле транскрибации');
	}
	return blocks.join('');
}
