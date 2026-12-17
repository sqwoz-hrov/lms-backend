import { Controller, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { FailStaleUploadsUsecase } from './fail-stale-uploads.usecase';

const CHECK_INTERVAL_MS = 60 * 60 * 1000;

@Controller()
export class FailStaleUploadsCron implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(FailStaleUploadsCron.name);
	private timer?: NodeJS.Timeout;
	private running = false;

	constructor(private readonly failStaleUploads: FailStaleUploadsUsecase) {}

	onModuleInit(): void {
		void this.run();
		this.timer = setInterval(() => void this.run(), CHECK_INTERVAL_MS).unref();
	}

	onModuleDestroy(): void {
		clearInterval(this.timer);
	}

	private async run(): Promise<void> {
		if (this.running) return;
		this.running = true;
		try {
			await this.failStaleUploads.execute();
		} catch (error) {
			this.logger.error('Failed to expire stale video uploads', error);
		} finally {
			this.running = false;
		}
	}
}
