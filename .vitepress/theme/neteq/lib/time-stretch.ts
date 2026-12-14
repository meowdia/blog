// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/time_stretch.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { AudioMultiVector } from "./audio-multi-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import { DspHelper } from "./dsp-helper.ts";
import {
	divW32W16,
	dotProductWithScale,
	maxAbsValueW16,
	maxAbsValueW32,
	normW32,
	shiftW32,
	sqrtFloor,
	vectorBitShiftW32ToW16,
	WORD32_MAX,
	WORD32_MIN,
} from "./spl.ts";

export type StretchReturnCode = "success" | "successLowEnergy" | "noStretch" | "error";

export interface StretchResult {
	returnCode: StretchReturnCode;
	lengthChange: number;
}

const CORRELATION_LEN = 50;
const LOG_CORRELATION_LEN = 6;
const MIN_LAG = 10;
const MAX_LAG = 60;
const DOWNSAMPLED_LEN = CORRELATION_LEN + MAX_LAG;
const CORRELATION_THRESHOLD = 14746;
const REF_CHANNEL = 0;

const w16 = (x: number) => (x << 16) >> 16;

export abstract class TimeStretch {
	protected static readonly CORRELATION_LEN = CORRELATION_LEN;
	protected static readonly LOG_CORRELATION_LEN = LOG_CORRELATION_LEN;
	protected static readonly MIN_LAG = MIN_LAG;
	protected static readonly MAX_LAG = MAX_LAG;
	protected static readonly DOWNSAMPLED_LEN = DOWNSAMPLED_LEN;
	protected static readonly CORRELATION_THRESHOLD = CORRELATION_THRESHOLD;
	protected static readonly REF_CHANNEL = REF_CHANNEL;

	protected readonly sampleRateHz: number;
	protected readonly fsMult: number;
	protected readonly numChannels: number;
	protected readonly backgroundNoise: BackgroundNoise;
	protected maxInputValue = 0;
	protected readonly downsampledInput = new Int16Array(DOWNSAMPLED_LEN);
	protected readonly autoCorrelation = new Int16Array(CORRELATION_LEN + 1);

	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise) {
		if (sampleRateHz !== 8000 && sampleRateHz !== 16000 && sampleRateHz !== 32000 && sampleRateHz !== 48000) {
			throw new RangeError(`Time stretching runs at 8, 16, 32 or 48 kHz, not ${sampleRateHz} Hz`);
		}
		if (!(numChannels > 0)) {
			throw new RangeError(`Time stretching needs at least one channel, not ${numChannels}`);
		}
		this.sampleRateHz = sampleRateHz;
		this.fsMult = Math.trunc(sampleRateHz / 8000);
		this.numChannels = numChannels;
		this.backgroundNoise = backgroundNoise;
	}

	timeStretchProcess(
		input: Int16Array,
		inputLength: number,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchResult {
		const samples15Ms = this.fsMult * 120;

		let signal: Int16Array;
		let signalLen: number;
		if (this.numChannels === 1) {
			signal = input;
			signalLen = inputLength;
		} else {
			signalLen = Math.trunc(inputLength / this.numChannels);
			signal = new Int16Array(signalLen);
			let j = REF_CHANNEL;
			for (let i = 0; i < signalLen; ++i) {
				signal[i] = input[j] ?? 0;
				j += this.numChannels;
			}
		}

		this.maxInputValue = maxAbsValueW16(signal, signalLen);

		DspHelper.downsampleTo4kHz(signal, signalLen, DOWNSAMPLED_LEN, this.sampleRateHz, true, this.downsampledInput);
		this.#autoCorrelation();

		const NUM_PEAKS = 1;
		const peak = [0];
		const peakValue = [0];
		DspHelper.peakDetection(this.autoCorrelation, CORRELATION_LEN, NUM_PEAKS, this.fsMult, peak, peakValue);
		let peakIndex = peak[0] ?? 0;

		peakIndex += MIN_LAG * this.fsMult * 2;

		let scaling = 31 - normW32(this.maxInputValue * this.maxInputValue) - normW32(peakIndex);
		scaling = Math.max(0, scaling);

		const vec1 = signal.subarray(samples15Ms - peakIndex);
		const vec2 = signal.subarray(samples15Ms);
		const vec1Energy = dotProductWithScale(vec1, vec1, peakIndex, scaling);
		const vec2Energy = dotProductWithScale(vec2, vec2, peakIndex, scaling);
		let crossCorr = dotProductWithScale(vec1, vec2, peakIndex, scaling);

		const activeSpeech = this.speechDetection(vec1Energy, vec2Energy, peakIndex, scaling);

		let bestCorrelation: number;
		if (!activeSpeech) {
			({ bestCorrelation, peakIndex } = this.setParametersForPassiveSpeech(signalLen, peakIndex));
		} else {
			let energy1Scale = Math.max(0, 16 - normW32(vec1Energy));
			const energy2Scale = Math.max(0, 16 - normW32(vec2Energy));

			if ((energy1Scale + energy2Scale) & 1) {
				energy1Scale += 1;
			}

			const vec1EnergyInt16 = w16(vec1Energy >> energy1Scale);
			const vec2EnergyInt16 = w16(vec2Energy >> energy2Scale);

			const sqrtEnergyProd = w16(sqrtFloor(vec1EnergyInt16 * vec2EnergyInt16));

			const tempScale = 14 - (energy1Scale + energy2Scale) / 2;
			crossCorr = shiftW32(crossCorr, tempScale);
			crossCorr = Math.max(0, crossCorr);
			bestCorrelation = w16(divW32W16(crossCorr, sqrtEnergyProd));
			bestCorrelation = Math.min(16384, bestCorrelation);
		}

		const returnCode = this.checkCriteriaAndStretch(
			input,
			inputLength,
			peakIndex,
			bestCorrelation,
			activeSpeech,
			fastMode,
			output,
		);
		switch (returnCode) {
			case "success":
			case "successLowEnergy":
				return { returnCode, lengthChange: peakIndex };
			case "noStretch":
			case "error":
				return { returnCode, lengthChange: 0 };
		}
	}

	protected abstract setParametersForPassiveSpeech(
		inputLength: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number };

	protected abstract checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode;

	#autoCorrelation() {
		const autoCorr = new Int32Array(CORRELATION_LEN);
		crossCorrelationWithAutoShift(
			this.downsampledInput.subarray(MAX_LAG),
			this.downsampledInput.subarray(MAX_LAG - MIN_LAG),
			CORRELATION_LEN,
			MAX_LAG - MIN_LAG,
			-1,
			autoCorr,
		);

		const maxCorr = maxAbsValueW32(autoCorr, CORRELATION_LEN);
		const scaling = Math.max(0, 17 - normW32(maxCorr));
		vectorBitShiftW32ToW16(this.autoCorrelation, CORRELATION_LEN, autoCorr, scaling);
	}

	private speechDetection(vec1Energy: number, vec2Energy: number, peakIndex: number, scaling: number) {
		let leftSide = Math.min(Math.max(Math.trunc((vec1Energy + vec2Energy) / 16), WORD32_MIN), WORD32_MAX);
		let rightSide: number;
		if (this.backgroundNoise.initialized) {
			rightSide = this.backgroundNoise.energy(REF_CHANNEL);
		} else {
			rightSide = 75000;
		}
		let rightScale = 16 - normW32(rightSide);
		rightScale = Math.max(0, rightScale);
		leftSide = leftSide >> rightScale;
		rightSide = Math.imul(peakIndex, rightSide >> rightScale);

		if (normW32(leftSide) < 2 * scaling) {
			const tempScale = normW32(leftSide);
			leftSide = leftSide << tempScale;
			rightSide = rightSide >> (2 * scaling - tempScale);
		} else {
			leftSide = leftSide << (2 * scaling);
		}
		return leftSide > rightSide;
	}
}
