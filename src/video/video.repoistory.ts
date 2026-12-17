import { Inject } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { DatabaseProvider } from '../infra/db/db.provider';
import { NewVideo, UploadedRange, UploadPhase, Video, VideoAggregation, VideoUpdate } from './video.entity';

export class VideoRepository {
	private readonly connection: Kysely<VideoAggregation>;

	constructor(@Inject(DatabaseProvider) dbProvider: DatabaseProvider) {
		this.connection = dbProvider.getDatabase<VideoAggregation>();
	}

	async save(
		data: Omit<
			NewVideo,
			'updated_at' | 'version' | 'uploaded_ranges' | 'upload_offset' | 'transcription_audio_storage_key'
		>,
	): Promise<Video> {
		return await this.connection.transaction().execute(async trx => {
			const res = await trx
				.insertInto('video')
				.values({
					...data,
					uploaded_ranges: [],
					upload_offset: String(0),
					transcription_audio_storage_key: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			return res;
		});
	}

	async update(id: string, updates: VideoUpdate, expectedPhase: UploadPhase): Promise<Video | undefined> {
		const uploadedRanges = updates.uploaded_ranges;
		return this.connection
			.updateTable('video')
			.set({
				...updates,
				...(uploadedRanges ? { uploaded_ranges: sql<UploadedRange[]>`${JSON.stringify(uploadedRanges)}` } : {}),
			})
			.where('id', '=', id)
			.where('phase', '=', expectedPhase)
			.returningAll()
			.executeTakeFirst();
	}

	async setPhase(id: string, phase: UploadPhase, expectedPhase: UploadPhase): Promise<Video | undefined> {
		return this.update(id, { phase }, expectedPhase);
	}

	async deleteById(id: string): Promise<void> {
		await this.connection.deleteFrom('video').where('id', '=', id).execute();
	}

	/**
	 * Атомарно фиксирует прогресс (offset + слитые диапазоны).
	 */
	async advanceProgress(id: string, nextOffset: number, mergedRanges: UploadedRange[]): Promise<Video | undefined> {
		return this.update(id, { upload_offset: String(nextOffset), uploaded_ranges: mergedRanges }, 'receiving');
	}

	async failStaleUploads(cutoffMs: number): Promise<Video[]> {
		return this.connection
			.updateTable('video')
			.set({ phase: 'failed' })
			.where('phase', 'in', ['receiving', 'converting', 'hashing', 'uploading_s3'])
			.where('tmp_path', 'is not', null)
			.where('updated_at', '<', String(cutoffMs))
			.returningAll()
			.execute();
	}

	async findFailedUploadIds(ids: string[]): Promise<string[]> {
		const failed = await this.connection
			.selectFrom('video')
			.select('id')
			.where('id', 'in', ids)
			.where('phase', '=', 'failed')
			.execute();
		return failed.map(video => video.id);
	}

	async findById(id: string): Promise<Video | undefined> {
		return await this.connection.selectFrom('video').selectAll().where('id', '=', id).limit(1).executeTakeFirst();
	}

	async find(filter: Partial<Video> = {}): Promise<Video[]> {
		let query = this.connection.selectFrom('video').selectAll();
		for (const key in filter) {
			query = query.where(key as keyof typeof filter, '=', filter[key]);
		}
		return await query.execute();
	}
}
