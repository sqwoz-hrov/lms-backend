import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { expect } from 'chai';
import { randomUUID } from 'crypto';
import { mkdtemp, readFile, readdir, rm } from 'fs/promises';
import { request } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import * as sinon from 'sinon';
import type { RequestWithUser } from '../../../common/interface/request-with-user.interface';
import { RoleGuard } from '../../../common/nest/guards/role.guard';
import { ChunkUploadService } from '../../services/chunk-upload.service';
import { WorkflowRunnerService } from '../../services/workflow-runner.service';
import { VideoUploadActivityService } from '../../services/video-upload-activity.service';
import type { Video } from '../../video.entity';
import { VideoRepository } from '../../video.repoistory';
import { FailStaleUploadsUsecase } from '../fail-stale-uploads/fail-stale-uploads.usecase';
import { UploadVideoController } from './upload-video.controller';
import { UploadVideoUsecase } from './upload-video.usecase';

describe('Resumable video upload', function () {
	this.timeout(5000);

	let app: INestApplication;
	let url: URL;
	let uploadDir: string;
	let previousUploadDir: string | undefined;
	let chunks: ChunkUploadService;
	const videos = new Map<string, Video>();
	const repository = sinon.createStubInstance(VideoRepository);
	const runner = sinon.createStubInstance(WorkflowRunnerService);

	before(async () => {
		uploadDir = await mkdtemp(join(tmpdir(), 'video-upload-test-'));
		previousUploadDir = process.env.VIDEO_UPLOAD_TMP_DIR;
		process.env.VIDEO_UPLOAD_TMP_DIR = uploadDir;
		repository.save.callsFake(async data => {
			const video: Video = {
				mime_type: null,
				converted_tmp_path: null,
				storage_key: null,
				checksum_sha256_base64: null,
				...data,
				id: randomUUID(),
				created_at: new Date(),
				updated_at: String(Date.now()),
				transcription_audio_storage_key: null,
				uploaded_ranges: [],
				upload_offset: '0',
			};
			videos.set(video.id, video);
			return video;
		});
		repository.findById.callsFake(async id => videos.get(id));
		repository.deleteById.callsFake(async id => {
			videos.delete(id);
		});
		repository.advanceProgress.callsFake(async (id, offset, ranges) => {
			const video = videos.get(id)!;
			video.upload_offset = String(offset);
			video.uploaded_ranges = ranges;
			return video;
		});
		runner.advance.resolves();
		const module = await Test.createTestingModule({
			controllers: [UploadVideoController],
			providers: [
				UploadVideoUsecase,
				ChunkUploadService,
				VideoUploadActivityService,
				FailStaleUploadsUsecase,
				{ provide: VideoRepository, useValue: repository },
				{ provide: WorkflowRunnerService, useValue: runner },
			],
		})
			.overrideGuard(RoleGuard)
			.useValue({ canActivate: () => true })
			.compile();
		app = module.createNestApplication({ logger: false });
		app.use((req: RequestWithUser, _res: unknown, next: () => void) => {
			req.user = { id: 'test-user' } as RequestWithUser['user'];
			next();
		});
		await app.listen(0, '127.0.0.1');
		url = new URL(`http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/videos`);
		chunks = app.get(ChunkUploadService);
	});

	after(async () => {
		await app?.close();
		if (previousUploadDir === undefined) delete process.env.VIDEO_UPLOAD_TMP_DIR;
		else process.env.VIDEO_UPLOAD_TMP_DIR = previousUploadDir;
		if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
	});

	function upload(bytes: string, range: string, sessionId?: string) {
		const body = new FormData();
		body.append('file', new Blob([bytes]), 'video.mp4');
		const headers = { 'Content-Range': range };
		if (sessionId) headers['Upload-Session-Id'] = sessionId;
		return fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(4000) });
	}

	function startChunk(range: string, sessionId?: string) {
		const headers: Record<string, string> = {
			'Content-Type': 'multipart/form-data; boundary=chunk',
			'Content-Range': range,
		};
		if (sessionId) headers['Upload-Session-Id'] = sessionId;
		const client = request(url, { method: 'POST', headers });
		client.on('error', () => {});
		client.write(
			'--chunk\r\nContent-Disposition: form-data; name="file"; filename="video.mp4"\r\n' +
				'Content-Type: application/octet-stream\r\n\r\n',
		);
		client.write(Buffer.alloc(32 * 1024));
		return client;
	}

	it('cleans up a disconnected first chunk and accepts a new upload', async () => {
		let start!: () => void;
		const started = new Promise<void>(resolve => {
			start = resolve;
		});
		let remove!: () => void;
		const deleted = new Promise<void>(resolve => {
			remove = resolve;
		});
		const writeChunk: ChunkUploadService['writeChunkAt'] = chunks.writeChunkAt.bind(chunks);
		const writeChunkStub = sinon.stub(chunks, 'writeChunkAt').callsFake(input => {
			const write = writeChunk(input);
			start();
			return write;
		});
		repository.deleteById.callsFake(async id => {
			videos.delete(id);
			remove();
		});

		const client = startChunk('bytes 0-65535/65536');
		try {
			await started;
			client.destroy();
			await deleted;

			expect(videos.size).to.equal(0);
			expect(await readdir(uploadDir)).to.deep.equal([]);
			expect(repository.advanceProgress.called).to.equal(false);
			expect(runner.advance.called).to.equal(false);

			const response = await upload('video', 'bytes 0-4/5');
			expect(response.status).to.equal(201);
			const { id } = await response.json();
			expect(await readFile(videos.get(id)!.tmp_path, 'utf8')).to.equal('video');
		} finally {
			client.destroy();
			writeChunkStub.restore();
		}
	});

	it('retries a failed chunk from the server offset and can replay the final chunk', async () => {
		const partial = await upload('first', 'bytes 0-4/10');
		expect(partial.status).to.equal(204);
		const sessionId = partial.headers.get('Upload-Session-Id')!;
		expect(partial.headers.get('Upload-Offset')).to.equal('5');

		const invalid = await upload('end', 'bytes 5-9/10', sessionId);
		expect(invalid.status).to.equal(400);
		await invalid.text();
		expect(videos.get(sessionId)?.upload_offset).to.equal('5');

		const complete = await upload('final', 'bytes 5-9/10', sessionId);
		expect(complete.status).to.equal(201);
		expect((await complete.json()).id).to.equal(sessionId);

		const replay = await upload('final', 'bytes 5-9/10', sessionId);
		expect(replay.status).to.equal(201);
		expect((await replay.json()).id).to.equal(sessionId);
		expect(await readFile(videos.get(sessionId)!.tmp_path, 'utf8')).to.equal('firstfinal');
		const advances = runner.advance.getCalls().filter(call => call.args[0] === sessionId);
		expect(advances).to.have.lengthOf(1);
	});
	it('closes a request for an expired upload and rejects subsequent chunks', async () => {
		const partial = await upload('first', 'bytes 0-4/65541');
		expect(partial.status).to.equal(204);
		const id = partial.headers.get('Upload-Session-Id')!;
		const video = videos.get(id)!;
		repository.failStaleUploads.callsFake(async () => {
			video.phase = 'failed';
			return [video];
		});
		repository.findFailedUploadIds.resolves([id]);

		let start!: () => void;
		const started = new Promise<void>(resolve => {
			start = resolve;
		});
		const writeChunk: ChunkUploadService['writeChunkAt'] = chunks.writeChunkAt.bind(chunks);
		const writeChunkStub = sinon.stub(chunks, 'writeChunkAt').callsFake(input => {
			const write = writeChunk(input);
			start();
			return write;
		});
		const client = startChunk('bytes 5-65540/65541', id);
		const closed = new Promise<void>(resolve => client.once('close', resolve));
		try {
			await started;
			await app.get(FailStaleUploadsUsecase).execute();
			await closed;

			expect(video.phase).to.equal('failed');
			expect(video.upload_offset).to.equal('5');
			const retry = await upload('final', 'bytes 5-9/65541', id);
			expect(retry.status).to.equal(409);
			await retry.text();
		} finally {
			client.destroy();
			writeChunkStub.restore();
		}
	});
});
