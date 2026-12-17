import { execFile } from 'child_process';
import { promisify } from 'util';
import type { FfprobeData } from 'fluent-ffmpeg';

const execFileAsync = promisify(execFile);

export type ProbeInfo = {
	vcodec?: string;
	vprofile?: string | number;
	vlevel?: number;
	vpixfmt?: string;
	acodec?: string;
};

export async function probeVideo(inputPath: string, signal?: AbortSignal): Promise<ProbeInfo> {
	const { stdout } = await execFileAsync(
		process.env.FFPROBE_PATH || 'ffprobe',
		['-v', 'error', '-show_streams', '-of', 'json', '-i', inputPath],
		{ signal, killSignal: 'SIGKILL' },
	);
	const data = JSON.parse(stdout) as FfprobeData;
	const v = data.streams.find(s => s.codec_type === 'video');
	const a = data.streams.find(s => s.codec_type === 'audio');

	return {
		vcodec: v?.codec_name,
		vprofile: typeof v?.profile === 'number' || typeof v?.profile === 'string' ? v.profile : undefined,
		vlevel: typeof v?.level === 'number' ? v.level : undefined,
		vpixfmt: v?.pix_fmt,
		acodec: a?.codec_name,
	};
}
