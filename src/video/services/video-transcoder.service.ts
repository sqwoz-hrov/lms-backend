import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as ffmpegFluent from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';

import { ensureFilenameExt } from '../utils/ensure-filename-extension';
import { detectVideoMime, type DetectedMime } from '../utils/detect-video-mimetype';
import { probeVideo } from '../utils/probe-video';
import { isBrowserCompatibleMp4 } from '../utils/is-browser-compatible-mp4';
import { parseHwAccel, pickVideoEncoder, type HwAccel } from '../utils/pick-video-encoder';

type EnsureOptions = {
	inputPath: string;
	originalFilename: string;
	signal?: AbortSignal;
};

type EnsureResult = {
	outputPath: string;
	outputFilename: string;
	mime: string;
	didTranscode: boolean;
};

type ExtractTranscriptionAudioOptions = {
	inputPath: string;
	signal?: AbortSignal;
};

@Injectable()
export class VideoTranscoderService {
	private readonly logger = new Logger(VideoTranscoderService.name);
	private readonly targetMime = 'video/mp4';
	private readonly compatibleExtensions = new Set([
		'mov',
		'mkv',
		'm4v',
		'avi',
		'wmv',
		'flv',
		'mpeg',
		'mpg',
		'ts',
		'webm',
		'ogv',
		'3gp',
		'mxf',
		'm2ts',
	]);

	constructor() {
		// Жестко указываем бинарь ffmpeg, чтобы поведение было предсказуемым в Docker/CI.
		if (ffmpegStatic) {
			ffmpegFluent.setFfmpegPath(ffmpegStatic);
		}
	}

	async ensureBrowserCompatible(opts: EnsureOptions): Promise<EnsureResult> {
		const { inputPath, originalFilename, signal } = opts;
		signal?.throwIfAborted();

		if (!fs.existsSync(inputPath)) {
			throw new Error(`Cannot transcode missing file at ${inputPath}`);
		}

		const normalizedFilename = ensureFilenameExt(originalFilename, 'mp4');

		let detected: DetectedMime | null = null;
		try {
			detected = await detectVideoMime(inputPath);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			this.logger.warn(`Failed to detect mime for ${inputPath}: ${message}`);
		}

		signal?.throwIfAborted();
		const ext = path.extname(inputPath).toLowerCase().replace('.', '');
		const isLikelyVideoExt = ext ? this.compatibleExtensions.has(ext) : false;
		const isAlreadyMp4 = detected?.mime === this.targetMime || ext === 'mp4';

		if (detected?.mime && !detected.mime.startsWith('video/')) {
			throw new Error(`Unsupported mime type for video conversion: ${detected.mime}`);
		}

		if (!detected && !isLikelyVideoExt && ext !== 'mp4') {
			throw new Error(
				`Unsupported or unrecognized video format for ${originalFilename}. Supported extensions: mp4, ${[
					...this.compatibleExtensions,
				].join(', ')}`,
			);
		}

		if (isAlreadyMp4) {
			return {
				outputPath: inputPath,
				outputFilename: normalizedFilename,
				mime: this.targetMime,
				didTranscode: false,
			};
		}

		const outputPath = this.buildOutputPath(inputPath);
		await this.runTranscodeSmart(inputPath, outputPath, signal);

		return {
			outputPath,
			outputFilename: normalizedFilename,
			mime: this.targetMime,
			didTranscode: true,
		};
	}

	async extractTranscriptionAudio(opts: ExtractTranscriptionAudioOptions): Promise<{ outputPath: string }> {
		const { inputPath, signal } = opts;
		signal?.throwIfAborted();
		if (!fs.existsSync(inputPath)) {
			throw new Error(`Cannot extract transcription audio from missing file at ${inputPath}`);
		}

		const outputPath = this.buildTranscriptionAudioOutputPath(inputPath);
		if (fs.existsSync(outputPath)) {
			fs.unlinkSync(outputPath);
		}

		const command = ffmpegFluent(inputPath)
			.noVideo()
			.audioCodec('pcm_s16le')
			.audioFrequency(16000)
			.audioChannels(1)
			.format('wav');
		await this.save(command, outputPath, signal);

		return { outputPath };
	}

	private buildOutputPath(input: string): string {
		const dir = path.dirname(input);
		const base = path.parse(input).name;
		let candidate = path.join(dir, `${base}.converted.mp4`);
		let attempt = 1;
		while (fs.existsSync(candidate)) {
			candidate = path.join(dir, `${base}.converted.${attempt}.mp4`);
			attempt += 1;
		}
		return candidate;
	}

	buildTranscriptionAudioOutputPath(input: string): string {
		const dir = path.dirname(input);
		const base = path.parse(input).name;
		return path.join(dir, `${base}.transcription.wav`);
	}

	private async runTranscodeSmart(input: string, output: string, signal?: AbortSignal): Promise<void> {
		const info = await probeVideo(input, signal);

		if (isBrowserCompatibleMp4(info)) {
			await this.remuxToMp4(input, output, signal);
			return;
		}

		const hw: HwAccel = parseHwAccel(process.env.FFMPEG_HW);
		const preset =
			process.env.FFMPEG_PRESET && process.env.FFMPEG_PRESET.length > 0 ? process.env.FFMPEG_PRESET : 'veryfast';
		const crf = process.env.FFMPEG_CRF && process.env.FFMPEG_CRF.length > 0 ? process.env.FFMPEG_CRF : '23';

		try {
			await this.transcodeToMp4(input, output, { hw, preset, crf, copyAudioIfAac: true }, signal);
		} catch (err) {
			signal?.throwIfAborted();
			const msg = err instanceof Error ? err.message : String(err);
			this.logger.warn(`Fallback to AAC transcode for audio due to error: ${msg}`);
			await this.transcodeToMp4(input, output, { hw, preset, crf, copyAudioIfAac: false }, signal);
		}
	}

	private async remuxToMp4(input: string, output: string, signal?: AbortSignal): Promise<void> {
		const command = ffmpegFluent(input)
			.outputOptions(['-map 0:v:0', '-map 0:a:0?', '-c copy', '-sn', '-dn', '-movflags +faststart'])
			.format('mp4');
		await this.save(command, output, signal);
	}

	private async transcodeToMp4(
		input: string,
		output: string,
		opts: { hw: HwAccel; preset: string; crf: string; copyAudioIfAac: boolean },
		signal?: AbortSignal,
	): Promise<void> {
		const { vcodec, extra } = pickVideoEncoder(opts.hw);

		const base = ffmpegFluent(input).outputOptions([
			'-map 0:v:0',
			'-map 0:a:0?',
			`-c:v ${vcodec}`,
			...extra,
			`-preset ${opts.preset}`,
			`-crf ${opts.crf}`,
			'-pix_fmt yuv420p',
			'-movflags +faststart',
			'-sn',
			'-dn',
		]);

		if (opts.copyAudioIfAac) {
			base.outputOptions(['-c:a copy']);
		} else {
			base.outputOptions(['-c:a aac', '-b:a 128k']);
		}

		await this.save(base.format('mp4'), output, signal);
	}

	private async save(command: ffmpegFluent.FfmpegCommand, output: string, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		const abort = () => {
			command.kill('SIGKILL');
		};
		try {
			await new Promise<void>((resolve, reject) => {
				command.on('start', () => {
					if (signal?.aborted) abort();
					else signal?.addEventListener('abort', abort, { once: true });
				});
				command.once('error', reject).once('end', resolve).save(output);
			});
		} finally {
			signal?.removeEventListener('abort', abort);
		}
	}
}
