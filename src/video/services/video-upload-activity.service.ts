import { Injectable } from '@nestjs/common';

@Injectable()
export class VideoUploadActivityService {
	private readonly active = new Map<string, Set<AbortController>>();

	track(videoId: string, controller: AbortController): () => void {
		const controllers = this.active.get(videoId) ?? new Set<AbortController>();
		controllers.add(controller);
		this.active.set(videoId, controllers);
		return () => {
			if (!controllers.delete(controller)) return;
			if (controllers.size === 0) this.active.delete(videoId);
		};
	}

	getActiveIds(): string[] {
		return [...this.active.keys()];
	}

	abort(videoId: string): void {
		for (const controller of this.active.get(videoId) ?? []) {
			controller.abort(new Error('Video upload expired'));
		}
	}
}
