import { Injectable, Logger } from '@nestjs/common';
import { VideoUploadActivityService } from '../../services/video-upload-activity.service';
import { WorkflowRunnerService } from '../../services/workflow-runner.service';
import { STALE_UPLOAD_AGE_MS } from '../../utils/constants';
import { VideoRepository } from '../../video.repoistory';

@Injectable()
export class FailStaleUploadsUsecase {
	private readonly logger = new Logger(FailStaleUploadsUsecase.name);

	constructor(
		private readonly videoRepo: VideoRepository,
		private readonly activity: VideoUploadActivityService,
		private readonly runner: WorkflowRunnerService,
	) {}

	async execute(now = Date.now()): Promise<void> {
		const expired = await this.videoRepo.failStaleUploads(now - STALE_UPLOAD_AGE_MS);
		for (const video of expired) {
			this.activity.abort(video.id);
			this.runner.notifyPhaseChanged(video);
		}

		// A different server may have marked one of our local uploads as failed.
		const activeIds = this.activity.getActiveIds();
		if (activeIds.length) {
			const failedIds = await this.videoRepo.findFailedUploadIds(activeIds);
			for (const id of failedIds) this.activity.abort(id);
		}

		if (expired.length) this.logger.log(`Failed ${expired.length} stale video upload(s)`);
	}
}
