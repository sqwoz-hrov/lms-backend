import { BadRequestException } from '@nestjs/common';

const cueHeader =
	/^([\t ]*(\d+)[\t ]*\r?\n[\t ]*\d+:\d{2}:\d{2}[,.]\d+[\t ]*-->[\t ]*\d+:\d{2}:\d{2}[,.]\d+[^\r\n]*)(\r?\n)/;
const speakerPrefix = /^[\t ]*(SPEAKER_\d+):[\t ]*/;

function findSrtCue(raw: string, lineId: number) {
	const prefix = /^(?:\uFEFF)?(?:[^\S\r\n]*\r?\n)*/.exec(raw)?.[0] ?? '';
	const suffix = /(?:\r?\n[^\S\r\n]*)+$/.exec(raw)?.[0] ?? '';

	// Retain separators and exact headers from the stored file.
	const blocks = raw.slice(prefix.length, raw.length - suffix.length).split(/(\r?\n(?:[^\S\r\n]*\r?\n)+)/);
	let cue: { index: number; header: string; newline: string; text: string } | undefined;
	for (let index = 0; index < blocks.length; index += 2) {
		const match = cueHeader.exec(blocks[index]);
		if (!match || Number(match[2]) !== lineId) continue;
		if (cue) {
			throw new BadRequestException('Номер реплики повторяется в файле транскрибации');
		}
		cue = { index, header: match[1], newline: match[3], text: blocks[index].slice(match[0].length) };
	}
	if (!cue) {
		throw new BadRequestException('Реплика не найдена в файле транскрибации');
	}
	return { prefix, suffix, blocks, cue };
}

export function replaceSrtCueText(raw: string, lineId: number, input: string): string {
	const text = input.trim();
	if (!text || /\r(?!\n)|\n[^\S\r\n]*\r?\n/.test(text)) {
		throw new BadRequestException('Текст реплики не может быть пустым или содержать пустые строки');
	}

	const { prefix, suffix, blocks, cue } = findSrtCue(raw, lineId);
	const speakerLabel = speakerPrefix.exec(cue.text)?.[0] ?? '';
	if (!speakerLabel && speakerPrefix.test(text)) {
		throw new BadRequestException('Не добавляйте метку говорящего в текст реплики');
	}

	blocks[cue.index] = cue.header + cue.newline + speakerLabel + text.replace(/\r?\n/g, cue.newline);
	return prefix + blocks.join('') + suffix;
}

export function deleteSrtCue(raw: string, lineId: number): string {
	const { prefix, suffix, blocks, cue } = findSrtCue(raw, lineId);
	preserveFollowingSpeaker(blocks, cue.index, speakerPrefix.exec(cue.text)?.[1]);

	// Drop one separator with the cue and keep the IDs used by generated reports.
	if (cue.index + 2 < blocks.length) {
		blocks.splice(cue.index, 2);
	} else {
		blocks.splice(Math.max(0, cue.index - 1));
	}

	const remaining = blocks.join('');
	return remaining.trim() ? prefix + remaining + suffix : '';
}

function preserveFollowingSpeaker(blocks: string[], index: number, speaker?: string): void {
	if (!speaker) return;

	let previousSpeaker: string | undefined;
	for (let previous = index - 2; previous >= 0 && !previousSpeaker; previous -= 2) {
		const header = cueHeader.exec(blocks[previous]);
		if (header) previousSpeaker = speakerPrefix.exec(blocks[previous].slice(header[0].length))?.[1];
	}
	if (speaker === previousSpeaker) return;

	for (let next = index + 2; next < blocks.length; next += 2) {
		const header = cueHeader.exec(blocks[next]);
		if (!header) continue;
		const text = blocks[next].slice(header[0].length);
		if (!speakerPrefix.test(text)) blocks[next] = header[0] + speaker + ': ' + text;
		return;
	}
}
