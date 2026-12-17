import type { PhaseHandleResult, PhaseHandler } from '../ports/phase-handler';
import type { Video } from '../video.entity';
import * as fs from 'fs';
import { VideoRepository } from '../video.repoistory';
import { VideoTranscoderService } from '../services/video-transcoder.service';

export class ConvertingHandler implements PhaseHandler {
	constructor(
		private readonly videoRepo: VideoRepository,
		private readonly transcoder: VideoTranscoderService,
	) {}

	async handle(video: Video, signal: AbortSignal): Promise<PhaseHandleResult> {
		if (!video.tmp_path || !fs.existsSync(video.tmp_path)) {
			throw new Error(`Tmp file missing for compression (video ${video.id})`);
		}

		await this.transcoder.extractTranscriptionAudio({ inputPath: video.tmp_path, signal });
		const result = await this.transcoder.ensureBrowserCompatible({
			inputPath: video.tmp_path,
			originalFilename: video.filename,
			signal,
		});

		signal.throwIfAborted();
		const stats = fs.statSync(result.outputPath);

		const updated = await this.videoRepo.update(
			video.id,
			{
				user_id: video.user_id,
				filename: result.outputFilename,
				mime_type: result.mime,
				total_size: String(stats.size),
				converted_tmp_path: result.outputPath,
			},
			'converting',
		);
		if (!updated) return { kind: 'terminal' };

		if (result.didTranscode && result.outputPath !== video.tmp_path && fs.existsSync(video.tmp_path)) {
			fs.unlinkSync(video.tmp_path);
		}

		return { kind: 'advance', nextPhase: 'hashing' };
	}
}
