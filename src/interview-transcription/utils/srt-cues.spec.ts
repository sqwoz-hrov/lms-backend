import { expect } from 'chai';
import { deleteSrtCue, replaceSrtCueText } from './srt-cues';

describe('SRT cue changes', () => {
	const first = '01\r\n00:00:00,752 --> 00:00:05,875\r\nSPEAKER_01: Первый';
	const middle = '4\r\n00:00:05.936-->00:00:06.776 X1:40\r\nSPEAKER_00: Второй\r\nПродолжение';
	const last = '6\r\n00:00:06,816 --> 00:00:11,220\r\nSPEAKER_02: Третий';
	const separator = '\r\n \r\n';
	const raw = '\uFEFF' + [first, middle, last].join(separator) + '\r\n';

	it('deletes the first, middle or last cue without changing the remaining IDs or formatting', () => {
		expect(deleteSrtCue(raw, 1)).to.equal('\uFEFF' + middle + separator + last + '\r\n');
		expect(deleteSrtCue(raw, 4)).to.equal('\uFEFF' + first + separator + last + '\r\n');
		expect(deleteSrtCue(raw, 6)).to.equal('\uFEFF' + first + separator + middle + '\r\n');
		expect(deleteSrtCue('\uFEFF' + first + '\r\n\r\n', 1)).to.equal('');
	});

	it('keeps the following cues attributed to the speaker they previously inherited', () => {
		const following = last.replace('SPEAKER_02: ', '');
		const transcript = [first, middle, following].join(separator);
		expect(deleteSrtCue(transcript, 4)).to.equal(first + separator + following.replace('Третий', 'SPEAKER_00: Третий'));
		const sameSpeaker = middle.replace('SPEAKER_00', 'SPEAKER_01');
		expect(deleteSrtCue([first, sameSpeaker, following].join(separator), 4)).to.equal(first + separator + following);
	});

	it('updates multiline cue text while keeping the original timestamp and speaker', () => {
		expect(replaceSrtCueText(raw, 4, 'Исправлено\nНовая строка')).to.equal(
			raw.replace('Второй\r\nПродолжение', 'Исправлено\r\nНовая строка'),
		);
		expect(() => replaceSrtCueText(raw, 4, 'Текст\n\nЛишний блок')).to.throw('пустые строки');
	});

	it('rejects missing or ambiguous cue IDs', () => {
		expect(() => deleteSrtCue(raw, 5)).to.throw('Реплика не найдена');
		expect(() => deleteSrtCue([first, first].join(separator), 1)).to.throw('Номер реплики повторяется');
	});
});
