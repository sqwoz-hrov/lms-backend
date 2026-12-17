import {
	BadRequestException,
	CallHandler,
	ExecutionContext,
	Injectable,
	NestInterceptor,
	Optional,
} from '@nestjs/common';
import { IncomingForm } from 'formidable';
import { finalize, Observable } from 'rxjs';
import { PassThrough } from 'stream';
import { RequestWithFile } from '../../interface/request-with-files.interface';
import { FormidableTimingProbe } from '../../testing/formidable-timing-probe';

@Injectable()
export class FileParserInterceptor implements NestInterceptor {
	constructor(@Optional() private readonly timingProbe?: FormidableTimingProbe) {}

	intercept(context: ExecutionContext, next: CallHandler<any>): Observable<any> {
		const req = context.switchToHttp().getRequest<RequestWithFile>();
		if (req.destroyed && !req.complete) {
			throw new BadRequestException('Upload interrupted');
		}

		this.timingProbe?.onRequestStart();

		const fileStream = new PassThrough();
		// Multipart parsing can fail before the controller starts reading the stream.
		fileStream.on('error', () => {});

		let filename: string | undefined;
		let resolveMetadata!: () => void;
		let rejectMetadata!: (error: BadRequestException) => void;
		const metadataPromise = new Promise<void>((resolve, reject) => {
			resolveMetadata = resolve;
			rejectMetadata = reject;
		});
		void metadataPromise.catch(() => {});

		const rejectUpload = (reason: unknown) => {
			const error =
				reason instanceof BadRequestException ? reason : new BadRequestException('Uploaded file is not valid');
			rejectMetadata(error);
			fileStream.destroy(error);
			return error;
		};
		const form = new IncomingForm({
			maxFiles: 1,
			keepExtensions: false,
			allowEmptyFiles: false,
			fileWriteStreamHandler: () => fileStream,
		});

		form.on('fileBegin', (_fieldName, file) => {
			filename = file.originalFilename ?? undefined;
			resolveMetadata();
		});
		form.on('error', rejectUpload);
		this.timingProbe?.onParseStart();

		let cancelParse!: (error: BadRequestException) => void;
		const canceled = new Promise<never>((_resolve, reject) => {
			cancelParse = reject;
		});
		const formParsePromise = Promise.race([form.parse(req), canceled])
			.catch(error => {
				throw rejectUpload(error);
			})
			.then(res => {
				if (!filename) throw rejectUpload(new BadRequestException('Filename is required'));
				return res;
			})
			.finally(() => this.timingProbe?.onParseEnd());
		void formParsePromise.catch(() => {});

		req['parsed-file'] = {
			stream: fileStream,
			formParsePromise,
			metadataPromise,
			abort: () => {
				const error = rejectUpload(new BadRequestException('Video upload expired'));
				cancelParse(error);
				req.destroy();
			},
			get filename() {
				return filename;
			},
		};
		return next.handle().pipe(finalize(() => fileStream.resume()));
	}
}
