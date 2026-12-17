import { expect } from 'chai';
import { Kysely, SqliteDialect } from 'kysely';
import { createRequire } from 'module';
import * as sinon from 'sinon';
import { DatabaseProvider } from '../../../infra/db/db.provider';
import { VideoUploadActivityService } from '../../services/video-upload-activity.service';
import { WorkflowRunnerService } from '../../services/workflow-runner.service';
import { STALE_UPLOAD_AGE_MS } from '../../utils/constants';
import { VideoRepository } from '../../video.repoistory';
import { FailStaleUploadsUsecase } from './fail-stale-uploads.usecase';

const Database = createRequire(__filename)('better-sqlite3') as typeof import('better-sqlite3');

describe('Fail stale video uploads', () => {
	it('expires inactive uploads, preserves recent progress and terminal phases, and cancels local work', async () => {
		const sqlite = new Database(':memory:');
		const database = new Kysely({ dialect: new SqliteDialect({ database: sqlite }) });
		try {
			sqlite.exec(
				'create table video (id text primary key, phase text, updated_at integer, upload_offset integer, uploaded_ranges text, tmp_path text)',
			);
			const now = Date.now();
			const cutoff = now - STALE_UPLOAD_AGE_MS;
			const insert = sqlite.prepare("insert into video values (?, ?, ?, 0, '[]', '/tmp/chunk.part')");
			const stalePhases = ['receiving', 'converting', 'hashing', 'uploading_s3'];
			for (const phase of stalePhases) insert.run(phase, phase, cutoff - 1);
			insert.run('recent', 'receiving', cutoff + 1);
			insert.run('boundary', 'receiving', cutoff);
			insert.run('completed', 'completed', cutoff - 1);
			insert.run('already-failed', 'failed', cutoff - 1);
			insert.run('legacy', 'receiving', cutoff - 1);
			sqlite.prepare("update video set tmp_path = null where id = 'legacy'").run();

			const provider = sinon.createStubInstance(DatabaseProvider);
			provider.getDatabase.returns(database);
			const repo = new VideoRepository(provider);
			const activity = new VideoUploadActivityService();
			const runner = sinon.createStubInstance(WorkflowRunnerService);
			const usecase = new FailStaleUploadsUsecase(repo, activity, runner);
			const receiving = new AbortController();
			const uploadingS3 = new AbortController();
			const alreadyFailed = new AbortController();
			const recent = new AbortController();
			activity.track('receiving', receiving);
			activity.track('uploading_s3', uploadingS3);
			activity.track('already-failed', alreadyFailed);
			activity.track('recent', recent);

			await usecase.execute(now);
			for (const id of stalePhases) expect((await repo.findById(id))?.phase).to.equal('failed');
			expect((await repo.findById('recent'))?.phase).to.equal('receiving');
			expect((await repo.findById('boundary'))?.phase).to.equal('receiving');
			expect((await repo.findById('completed'))?.phase).to.equal('completed');
			expect((await repo.findById('legacy'))?.phase).to.equal('receiving');
			expect(receiving.signal.aborted).to.equal(true);
			expect(uploadingS3.signal.aborted).to.equal(true);
			expect(alreadyFailed.signal.aborted).to.equal(true);
			expect(recent.signal.aborted).to.equal(false);
			expect(runner.notifyPhaseChanged.callCount).to.equal(stalePhases.length);
			expect(await repo.advanceProgress('receiving', 5, [{ start: 0, end: 4 }])).to.equal(undefined);
			expect(await repo.setPhase('hashing', 'uploading_s3', 'hashing')).to.equal(undefined);
		} finally {
			await database.destroy();
		}
	});
});
