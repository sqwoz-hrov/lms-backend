import { BadRequestException } from '@nestjs/common';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import * as fs from 'fs';

/**
 * Пишет readable в filePath с позиции offset.
 * Гарантирует запись ровно expectedLength байт (иначе бросит ошибку).
 * Использует pwrite через fs.write с явной позицией.
 */
export async function writeStreamAtPosition(
	readable: Readable,
	filePath: string,
	offset: number,
	expectedLength: number,
) {
	let received = 0;
	const checkLength = new Transform({
		transform(chunk: Buffer, _enc, cb) {
			received += chunk.length;
			if (received > expectedLength) return cb(new BadRequestException('Chunk length mismatch'));
			cb(null, chunk);
		},
		flush(cb) {
			cb(received === expectedLength ? undefined : new BadRequestException('Chunk length mismatch'));
		},
	});
	await pipeline(readable, checkLength, fs.createWriteStream(filePath, { flags: 'r+', start: offset }));
}
