// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/dsp_helper.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import { behind, downsampleFast, maxIndexW16, WORD32_MAX } from "./spl.ts";

const w16 = (x: number) => (x << 16) >> 16;

export interface WritableArray {
	[index: number]: number;
}

const PARABOLA_COEFFICIENTS: readonly (readonly [number, number, number])[] = [
	[120, 32, 64],
	[140, 44, 75],
	[150, 50, 80],
	[160, 57, 85],
	[180, 72, 96],
	[200, 89, 107],
	[210, 98, 112],
	[220, 108, 117],
	[240, 128, 128],
	[260, 150, 139],
	[270, 162, 144],
	[280, 174, 149],
	[300, 200, 160],
	[320, 228, 171],
	[330, 242, 176],
	[340, 257, 181],
	[360, 288, 192],
];

const DOWNSAMPLE_8KHZ_TBL = Int16Array.of(1229, 1638, 1229);
const DOWNSAMPLE_16KHZ_TBL = Int16Array.of(614, 819, 1229, 819, 614);
const DOWNSAMPLE_32KHZ_TBL = Int16Array.of(584, 512, 625, 667, 625, 512, 584);
const DOWNSAMPLE_48KHZ_TBL = Int16Array.of(1019, 390, 427, 440, 427, 390, 1019);

function rampSignal(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array): number;
function rampSignal(signal: Int16Array, length: number, factor: number, increment: number): number;
function rampSignal(signal: AudioVector, startIndex: number, length: number, factor: number, increment: number): number;
function rampSignal(
	signal: AudioMultiVector,
	startIndex: number,
	length: number,
	factor: number,
	increment: number,
): number;
function rampSignal(
	signal: Int16Array | AudioVector | AudioMultiVector,
	a: number,
	b: number,
	c: number,
	d?: number | Int16Array,
): number {
	if (signal instanceof AudioVector) {
		return rampAudioVector(signal, a, b, c, d as number);
	}
	if (signal instanceof AudioMultiVector) {
		const startIndex = a;
		const length = b;
		const factor = c;
		if (startIndex + length > signal.size) {
			return factor;
		}
		let endFactor = 0;
		for (let channel = 0; channel < signal.channels; ++channel) {
			endFactor = rampAudioVector(signal.channel(channel), startIndex, length, factor, d as number);
		}
		return endFactor;
	}
	return rampArray(signal, a, b, c, d === undefined ? signal : (d as Int16Array));
}

function rampArray(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array) {
	let factorQ20 = ((factor << 6) + 32) | 0;
	for (let i = 0; i < length; ++i) {
		output[i] = (Math.imul(factor, input[i] ?? 0) + 8192) >> 14;
		factorQ20 = (factorQ20 + increment) | 0;
		factorQ20 = Math.max(factorQ20, 0);
		factor = Math.min(factorQ20 >> 6, 16384);
	}
	return factor;
}

function rampAudioVector(signal: AudioVector, startIndex: number, length: number, factor: number, increment: number) {
	let factorQ20 = ((factor << 6) + 32) | 0;
	for (let i = startIndex; i < startIndex + length; ++i) {
		signal.set(i, (Math.imul(factor, signal.get(i)) + 8192) >> 14);
		factorQ20 = (factorQ20 + increment) | 0;
		factorQ20 = Math.max(factorQ20, 0);
		factor = Math.min(factorQ20 >> 6, 16384);
	}
	return factor;
}

function midpoint(a: number, b: number) {
	return a <= b ? a + ((b - a) >> 1) : a - ((a - b) >> 1);
}

function refinePeak(data: Int16Array, peak: number, edgeIndex: number, next: number, fsMult: number) {
	if (peak === 0) {
		return { peakIndex: 0, peakValue: data[0] ?? 0 };
	}
	if (peak === edgeIndex) {
		const value = data[peak] ?? 0;
		if (value > next) {
			return parabolicFit([data[peak - 1] ?? 0, value, next], fsMult, peak);
		}
		return { peakIndex: (peak * 2 + 1) * fsMult, peakValue: midpoint(value, next) };
	}
	return parabolicFit(data.subarray(peak - 1, peak + 2), fsMult, peak);
}

function peakDetection(
	data: Int16Array,
	dataLength: number,
	numPeaks: number,
	fsMult: number,
	peakIndex: WritableArray,
	peakValue: WritableArray,
) {
	if (dataLength === 0) {
		return;
	}
	const singlePeak = numPeaks === 1;
	const searchLength = singlePeak ? dataLength : dataLength - 1;
	const edgeIndex = searchLength - 1;

	for (let i = 0; i < numPeaks; i++) {
		const peak = maxIndexW16(data, searchLength);
		const next = singlePeak && peak === edgeIndex ? 0 : (data[peak + 1] ?? 0);
		const refined = refinePeak(data.subarray(0, dataLength), peak, edgeIndex, next, fsMult);
		peakIndex[i] = refined.peakIndex;
		peakValue[i] = refined.peakValue;

		if (i !== numPeaks - 1) {
			const minIndex = peak > 2 ? peak - 2 : 0;
			const maxIndex = Math.min(dataLength - 1, peak + 2);
			data.fill(0, minIndex, maxIndex + 1);
		}
	}
}

function parabolicFit(signalPoints: ArrayLike<number>, fsMult: number, peakIndex: number) {
	let fitIndex: readonly number[];
	if (fsMult === 1) {
		fitIndex = [0, 8, 16];
	} else if (fsMult === 2) {
		fitIndex = [0, 4, 8, 12, 16];
	} else if (fsMult === 4) {
		fitIndex = [0, 2, 4, 6, 8, 10, 12, 14, 16];
	} else {
		fitIndex = [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 16];
	}
	const row = (index: number) => PARABOLA_COEFFICIENTS[fitIndex[index] ?? 0] ?? [0, 0, 0];

	const p0 = signalPoints[0] ?? 0;
	const p1 = signalPoints[1] ?? 0;
	const p2 = signalPoints[2] ?? 0;
	const num = p0 * -3 + p1 * 4 - p2;
	const den = p0 + p1 * -2 + p2;
	const temp = num * 120;
	let flag = 1;
	const stp = w16(row(fsMult)[0] - row(fsMult - 1)[0]);
	const strt = w16(Math.trunc((row(fsMult)[0] + row(fsMult - 1)[0]) / 2));
	let lmt: number;
	if (temp < -den * strt) {
		lmt = w16(strt - stp);
		while (flag) {
			if (flag === fsMult || temp > -den * lmt) {
				const coefficients = row(fsMult - flag);
				const peakValue = w16(Math.trunc((den * coefficients[1] + num * coefficients[2] + p0 * 256) / 256));
				return { peakIndex: peakIndex * 2 * fsMult - flag, peakValue };
			}
			flag++;
			lmt = w16(lmt - stp);
		}
	} else if (temp > -den * (strt + stp)) {
		lmt = w16(strt + 2 * stp);
		while (flag) {
			if (flag === fsMult || temp < -den * lmt) {
				const coefficients = row(fsMult + flag);
				const peakValue = w16(Math.trunc((den * coefficients[1] + num * coefficients[2] + p0 * 256) / 256));
				return { peakIndex: peakIndex * 2 * fsMult + flag, peakValue };
			}
			flag++;
			lmt = w16(lmt + stp);
		}
	}
	return { peakIndex: peakIndex * 2 * fsMult, peakValue: p1 };
}

function minDistortion(signal: Int16Array, minLag: number, maxLag: number, length: number) {
	const history = behind(signal, maxLag);
	let bestIndex = 0;
	let minDistortion = WORD32_MAX;
	for (let i = minLag; i <= maxLag; i++) {
		let sumDiff = 0;
		const offset = maxLag - i;
		for (let j = 0; j < length; j++) {
			sumDiff = (sumDiff + Math.abs((signal[j] ?? 0) - (history[offset + j] ?? 0))) | 0;
		}
		if (sumDiff < minDistortion) {
			minDistortion = sumDiff;
			bestIndex = i;
		}
	}
	return { bestIndex, distortionValue: minDistortion };
}

function crossFade(
	input1: Int16Array,
	input2: Int16Array,
	length: number,
	mixFactor: number,
	factorDecrement: number,
	output: Int16Array,
) {
	let factor = w16(mixFactor);
	let complementFactor = w16(16384 - factor);
	for (let i = 0; i < length; i++) {
		output[i] = (Math.imul(factor, input1[i] ?? 0) + Math.imul(complementFactor, input2[i] ?? 0) + 8192) >> 14;
		factor = w16(factor - factorDecrement);
		complementFactor = w16(complementFactor + factorDecrement);
	}
	return factor;
}

function unmuteSignal(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array) {
	let factor16b = factor & 0xffff;
	let factor32b = (factor16b << 6) + 32;
	for (let i = 0; i < length; i++) {
		output[i] = (Math.imul(factor16b, input[i] ?? 0) + 8192) >> 14;
		factor32b = Math.max((factor32b + increment) | 0, 0);
		factor16b = Math.min(16384, factor32b >> 6);
	}
	return w16(factor16b);
}

function muteSignal(signal: Int16Array, muteSlope: number, length: number) {
	let factor = (16384 << 6) + 32;
	for (let i = 0; i < length; i++) {
		signal[i] = (Math.imul(factor >> 6, signal[i] ?? 0) + 8192) >> 14;
		factor = (factor - muteSlope) | 0;
	}
}

function downsampleTo4kHz(
	input: Int16Array,
	inputLength: number,
	outputLength: number,
	inputRateHz: number,
	compensateDelay: boolean,
	output: Int16Array,
) {
	let filterCoefficients: Int16Array;
	let filterLength: number;
	let filterDelay: number;
	let factor: number;
	switch (inputRateHz) {
		case 8000:
			filterLength = 3;
			factor = 2;
			filterCoefficients = DOWNSAMPLE_8KHZ_TBL;
			filterDelay = 1 + 1;
			break;
		case 16000:
			filterLength = 5;
			factor = 4;
			filterCoefficients = DOWNSAMPLE_16KHZ_TBL;
			filterDelay = 2 + 1;
			break;
		case 32000:
			filterLength = 7;
			factor = 8;
			filterCoefficients = DOWNSAMPLE_32KHZ_TBL;
			filterDelay = 3 + 1;
			break;
		case 48000:
			filterLength = 7;
			factor = 12;
			filterCoefficients = DOWNSAMPLE_48KHZ_TBL;
			filterDelay = 3 + 1;
			break;
		default:
			return -1;
	}
	if (!compensateDelay) {
		filterDelay = 0;
	}
	return downsampleFast(
		input.subarray(filterLength - 1),
		inputLength - filterLength + 1,
		output,
		outputLength,
		filterCoefficients,
		filterLength,
		factor,
		filterDelay,
	);
}

export const DspHelper = Object.freeze({
	DOWNSAMPLE_8KHZ_TBL,
	DOWNSAMPLE_16KHZ_TBL,
	DOWNSAMPLE_32KHZ_TBL,
	DOWNSAMPLE_48KHZ_TBL,

	MUTE_FACTOR_START_8KHZ: 27307,
	MUTE_FACTOR_INCREMENT_8KHZ: -5461,
	UNMUTE_FACTOR_START_8KHZ: 5461,
	UNMUTE_FACTOR_INCREMENT_8KHZ: 5461,
	MUTE_FACTOR_START_16KHZ: 29789,
	MUTE_FACTOR_INCREMENT_16KHZ: -2979,
	UNMUTE_FACTOR_START_16KHZ: 2979,
	UNMUTE_FACTOR_INCREMENT_16KHZ: 2979,
	MUTE_FACTOR_START_32KHZ: 31208,
	MUTE_FACTOR_INCREMENT_32KHZ: -1560,
	UNMUTE_FACTOR_START_32KHZ: 1560,
	UNMUTE_FACTOR_INCREMENT_32KHZ: 1560,
	MUTE_FACTOR_START_48KHZ: 31711,
	MUTE_FACTOR_INCREMENT_48KHZ: -1057,
	UNMUTE_FACTOR_START_48KHZ: 1057,
	UNMUTE_FACTOR_INCREMENT_48KHZ: 1057,

	PARABOLA_COEFFICIENTS,

	rampSignal,
	peakDetection,
	parabolicFit,
	minDistortion,
	crossFade,
	unmuteSignal,
	muteSignal,
	downsampleTo4kHz,
});
