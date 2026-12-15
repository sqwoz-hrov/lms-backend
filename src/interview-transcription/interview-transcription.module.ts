import { DynamicModule, Module } from '@nestjs/common';
import { VideoRepository } from '../video/video.repoistory';
import { TensordockFakeAdapter } from './adapters/tensordock-fake.adapter';
import { TensordockAdapter } from './adapters/tensordock.adapter';
import { InterviewTranscriptionRepository } from './interview-transcription.repository';
import { VM_ORCHESTRATOR_ADAPTER } from './ports/vm-orchestrator.adapter';
import { InterviewTranscriptionService } from './services/interview-transcription.service';
import { HandleTranscriptionFinishWebhookController } from './usecase/handle-transcription-finish-webhook/handle-transcription-finish-webhook.controller';
import { HandleTranscriptionFinishWebhookUsecase } from './usecase/handle-transcription-finish-webhook/handle-transcription-finish-webhook.usecase';
import { StartInterviewTranscriptionController } from './usecase/start-transcription/start-interview-transcription.controller';
import { StartInterviewTranscriptionUsecase } from './usecase/start-transcription/start-interview-transcription.usecase';
import { ListInterviewTranscriptionsController } from './usecase/list-transcriptions/list-interview-transcriptions.controller';
import { ListInterviewTranscriptionsUsecase } from './usecase/list-transcriptions/list-interview-transcriptions.usecase';
import { GetInterviewTranscriptionByVideoIdController } from './usecase/get-transcription-by-video-id/get-interview-transcription-by-video-id.controller';
import { GetInterviewTranscriptionByVideoIdUsecase } from './usecase/get-transcription-by-video-id/get-interview-transcription-by-video-id.usecase';
import { S3VideoStorageAdapter } from '../video/adapters/s3-video-storage.adapter';
import { GetInterviewTranscriptionController } from './usecase/get-transcription/get-interview-transcription.controller';
import { GetInterviewTranscriptionUsecase } from './usecase/get-transcription/get-interview-transcription.usecase';
import { RestartInterviewTranscriptionController } from './usecase/restart-transcription/restart-interview-transcription.controller';
import { RestartInterviewTranscriptionUsecase } from './usecase/restart-transcription/restart-interview-transcription.usecase';
import { UpdateInterviewTranscriptionController } from './usecase/update-transcription/update-interview-transcription.controller';
import { UpdateInterviewTranscriptionUsecase } from './usecase/update-transcription/update-interview-transcription.usecase';
import { HandleTranscriptionFailedCancelledWebhookController } from './usecase/handle-transcription-failed-cancelled-webhook/handle-transcription-failed-cancelled-webhook.controller';
import { HandleTranscriptionFailedCancelledWebhookUsecase } from './usecase/handle-transcription-failed-cancelled-webhook/handle-transcription-failed-cancelled-webhook.usecase';
import { LimitsModule } from '../limits/limits.module';

@Module({})
export class InterviewTranscriptionModule {
	static forRoot({ useFakeVmOrchestrator }: { useFakeVmOrchestrator: boolean }): DynamicModule {
		return {
			module: InterviewTranscriptionModule,
			imports: [LimitsModule],
			controllers: [
				StartInterviewTranscriptionController,
				RestartInterviewTranscriptionController,
				HandleTranscriptionFinishWebhookController,
				HandleTranscriptionFailedCancelledWebhookController,
				ListInterviewTranscriptionsController,
				GetInterviewTranscriptionByVideoIdController,
				GetInterviewTranscriptionController,
				UpdateInterviewTranscriptionController,
			],
			providers: [
				InterviewTranscriptionRepository,
				InterviewTranscriptionService,
				StartInterviewTranscriptionUsecase,
				RestartInterviewTranscriptionUsecase,
				HandleTranscriptionFinishWebhookUsecase,
				HandleTranscriptionFailedCancelledWebhookUsecase,
				ListInterviewTranscriptionsUsecase,
				GetInterviewTranscriptionByVideoIdUsecase,
				GetInterviewTranscriptionUsecase,
				UpdateInterviewTranscriptionUsecase,
				VideoRepository,
				S3VideoStorageAdapter,
				{
					provide: VM_ORCHESTRATOR_ADAPTER,
					useClass: useFakeVmOrchestrator ? TensordockFakeAdapter : TensordockAdapter,
				},
			],
		};
	}
}
