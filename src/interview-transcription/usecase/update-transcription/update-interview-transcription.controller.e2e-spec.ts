import { HttpStatus, INestApplication } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { expect } from 'chai';
import { randomUUID } from 'node:crypto';
import { createTestAdmin, createTestUser } from '../../../../test/fixtures/user.fixture';
import { createTestVideoRecord } from '../../../../test/fixtures/video-db.fixture';
import { createTestInterviewTranscription } from '../../../../test/fixtures/interview-transcription.fixture';
import { ISharedContext } from '../../../../test/setup/test.app-setup';
import { TestHttpClient } from '../../../../test/test.http-client';
import { jwtConfig } from '../../../config';
import { DatabaseProvider } from '../../../infra/db/db.provider';
import { S3VideoStorageAdapter } from '../../../video/adapters/s3-video-storage.adapter';
import { InterviewTranscriptionsTestRepository } from '../../test-utils/test.repo';
import { InterviewTranscriptionsTestSdk } from '../../test-utils/test.sdk';
import { UsersTestRepository } from '../../../user/test-utils/test.repo';
import { VideosTestRepository } from '../../../video/test-utils/test.repo';

describe('[E2E] Update interview transcription usecase', () => {
	let app: INestApplication;
	let usersRepo: UsersTestRepository;
	let videosRepo: VideosTestRepository;
	let transcriptionsRepo: InterviewTranscriptionsTestRepository;
	let s3StorageAdapter: S3VideoStorageAdapter;
	let sdk: InterviewTranscriptionsTestSdk;

	before(function (this: ISharedContext) {
		app = this.app;
		const db = app.get(DatabaseProvider);
		usersRepo = new UsersTestRepository(db);
		videosRepo = new VideosTestRepository(db);
		transcriptionsRepo = new InterviewTranscriptionsTestRepository(db);
		s3StorageAdapter = app.get(S3VideoStorageAdapter);
		sdk = new InterviewTranscriptionsTestSdk(
			new TestHttpClient(
				{
					host: 'http://127.0.0.1',
					port: 3000,
				},
				app.get<ConfigType<typeof jwtConfig>>(jwtConfig.KEY),
			),
		);
	});

	afterEach(async () => {
		await transcriptionsRepo.clearAll();
		await videosRepo.clearAll();
		await usersRepo.clearAll();
	});

	it('rejects unauthenticated calls', async () => {
		const res = await sdk.updateTranscription({
			params: { transcription_id: randomUUID() },
			content: 'updated',
			userMeta: { isAuth: false },
		});

		expect(res.status).to.equal(HttpStatus.UNAUTHORIZED);
	});

	it('rejects non-admin calls', async () => {
		const owner = await createTestUser(usersRepo);
		const video = await createTestVideoRecord(videosRepo, owner.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id);

		const res = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: 'updated',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: owner.id },
		});

		expect(res.status).to.equal(HttpStatus.UNAUTHORIZED);
	});

	it('returns 404 when transcription does not exist', async () => {
		const admin = await createTestAdmin(usersRepo);

		const res = await sdk.updateTranscription({
			params: { transcription_id: randomUUID() },
			content: 'updated',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});

		expect(res.status).to.equal(HttpStatus.NOT_FOUND);
	});

	it("returns 403 when admin edits someone else's transcription", async () => {
		const admin = await createTestAdmin(usersRepo);
		const owner = await createTestUser(usersRepo);
		const video = await createTestVideoRecord(videosRepo, owner.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id);

		const res = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: 'updated',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});

		expect(res.status).to.equal(HttpStatus.FORBIDDEN);
	});

	it('returns 400 when transcription is not done', async () => {
		const admin = await createTestAdmin(usersRepo);
		const video = await createTestVideoRecord(videosRepo, admin.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id, {
			status: 'processing',
			s3_transcription_key: null,
		});

		const res = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: 'updated',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});

		expect(res.status).to.equal(HttpStatus.BAD_REQUEST);
	});

	it('returns 400 when content is empty', async () => {
		const admin = await createTestAdmin(usersRepo);
		const video = await createTestVideoRecord(videosRepo, admin.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id);

		const res = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: '',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});

		expect(res.status).to.equal(HttpStatus.BAD_REQUEST);
	});

	it('allows admin to edit his own transcription and stores updated content', async () => {
		const admin = await createTestAdmin(usersRepo);
		const video = await createTestVideoRecord(videosRepo, admin.id);
		const storageKey = `transcriptions/${randomUUID()}.json`;
		const originalContent =
			'1\r\n00:00:00,752 --> 00:00:05,875\r\nSPEAKER_01: Почему сложно?\r\n\r\n' +
			'2\r\n00:00:05,936 --> 00:00:06,776\r\nСледующая реплика\r\n';
		const updatedContent = originalContent.replace('Почему сложно?', 'Исправлено\r\nПродолжение');

		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id, {
			s3_transcription_key: storageKey,
		});
		await s3StorageAdapter.saveTranscriptionContent(storageKey, originalContent);

		const res = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: 'Исправлено\nПродолжение',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});

		expect(res.status).to.equal(HttpStatus.OK);
		if (res.status !== HttpStatus.OK) throw new Error('Failed to update transcription');

		expect(res.body.id).to.equal(transcription.id);
		expect(res.body.video_id).to.equal(video.id);
		expect(res.body.transcription_url).to.be.a('string');

		const storedContent = await s3StorageAdapter.getTranscriptionContent(storageKey);
		expect(storedContent.content).to.equal(updatedContent);

		const stored = await transcriptionsRepo.findById(transcription.id);
		expect(stored?.updated_at.getTime()).to.be.greaterThan(transcription.updated_at.getTime());

		const invalidEdit = await sdk.updateTranscription({
			params: { transcription_id: transcription.id },
			content: 'Текст\n\nЛишний блок',
			userMeta: { isAuth: true, isWrongAccessJwt: false, userId: admin.id },
		});
		expect(invalidEdit.status).to.equal(HttpStatus.BAD_REQUEST);
		expect((await s3StorageAdapter.getTranscriptionContent(storageKey)).content).to.equal(updatedContent);
	});

	it('removes one stored cue only for the owning admin', async () => {
		const admin = await createTestAdmin(usersRepo);
		const otherAdmin = await createTestAdmin(usersRepo);
		const user = await createTestUser(usersRepo);
		const video = await createTestVideoRecord(videosRepo, admin.id);
		const storageKey = `transcriptions/${randomUUID()}.srt`;
		const first = '1\n00:00:00,752 --> 00:00:05,875\nSPEAKER_01: Первая реплика';
		const second = '2\n00:00:05,936 --> 00:00:06,776\nSPEAKER_01: Лишняя реплика';
		const third = '3\n00:00:06,816 --> 00:00:11,220\nSPEAKER_00: Третья реплика';
		const originalContent = [first, second, third].join('\n\n') + '\n';
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id, {
			s3_transcription_key: storageKey,
		});
		await s3StorageAdapter.saveTranscriptionContent(storageKey, originalContent);
		const params = { id: transcription.id, lineId: 2 };

		for (const [userId, status] of [
			[user.id, HttpStatus.UNAUTHORIZED],
			[otherAdmin.id, HttpStatus.FORBIDDEN],
		] as const) {
			const response = await sdk.deleteCue({ params, userMeta: { isAuth: true, isWrongAccessJwt: false, userId } });
			expect(response.status).to.equal(status);
		}
		expect((await s3StorageAdapter.getTranscriptionContent(storageKey)).content).to.equal(originalContent);

		const userMeta = { isAuth: true, isWrongAccessJwt: false, userId: admin.id } as const;
		const invalid = await sdk.deleteCue({ params: { ...params, lineId: 0 }, userMeta });
		expect(invalid.status).to.equal(HttpStatus.BAD_REQUEST);

		const response = await sdk.deleteCue({ params, userMeta });
		expect(response.status).to.equal(HttpStatus.OK);
		if (response.status !== HttpStatus.OK) throw new Error('Failed to delete cue');
		expect(response.body.transcription_url).to.be.a('string');
		expect((await s3StorageAdapter.getTranscriptionContent(storageKey)).content).to.equal(
			first + '\n\n' + third + '\n',
		);
	});

	it('allows the owning admin to name a transcription and restore the filename fallback', async () => {
		const admin = await createTestAdmin(usersRepo);
		const video = await createTestVideoRecord(videosRepo, admin.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id);
		const userMeta = { isAuth: true, isWrongAccessJwt: false, userId: admin.id } as const;

		const named = await sdk.renameTranscription({
			params: { id: transcription.id, name: '  Интервью по Python  ' },
			userMeta,
		});
		expect(named.status).to.equal(HttpStatus.NO_CONTENT);
		expect((await transcriptionsRepo.findById(transcription.id))?.name).to.equal('Интервью по Python');

		const invalid = await sdk.renameTranscription({
			params: { id: transcription.id, name: 'a'.repeat(201) },
			userMeta,
		});
		expect(invalid.status).to.equal(HttpStatus.BAD_REQUEST);

		const reset = await sdk.renameTranscription({ params: { id: transcription.id, name: '  ' }, userMeta });
		expect(reset.status).to.equal(HttpStatus.NO_CONTENT);
		expect((await transcriptionsRepo.findById(transcription.id))?.name).to.equal(null);
	});

	it('denies renames by the non-admin owner and by an admin who does not own the transcription', async () => {
		const owner = await createTestUser(usersRepo);
		const admin = await createTestAdmin(usersRepo);
		const video = await createTestVideoRecord(videosRepo, owner.id);
		const transcription = await createTestInterviewTranscription(transcriptionsRepo, video.id);

		for (const [userId, status] of [
			[owner.id, HttpStatus.UNAUTHORIZED],
			[admin.id, HttpStatus.FORBIDDEN],
		] as const) {
			const response = await sdk.renameTranscription({
				params: { id: transcription.id, name: 'Название' },
				userMeta: { isAuth: true, isWrongAccessJwt: false, userId },
			});
			expect(response.status).to.equal(status);
		}
		expect((await transcriptionsRepo.findById(transcription.id))?.name).to.equal(null);
	});
});
