// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/accelerate.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import { type StretchResult, type StretchReturnCode, TimeStretch } from "./time-stretch.ts";

export type { StretchResult, StretchReturnCode } from "./time-stretch.ts";

export class Accelerate extends TimeStretch {
	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise) {
		super(sampleRateHz, numChannels, backgroundNoise);
	}

	process(input: Int16Array, inputLength: number, fastAccelerate: boolean, output: AudioMultiVector): StretchResult {
		const K15MS = 120;
		if (this.numChannels === 0 || Math.trunc(inputLength / this.numChannels) < (2 * K15MS - 1) * this.fsMult) {
			output.pushBackInterleaved(input.subarray(0, inputLength));
			return { returnCode: "error", lengthChange: 0 };
		}
		return this.timeStretchProcess(input, inputLength, fastAccelerate, output);
	}

	protected override setParametersForPassiveSpeech(
		_len: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number } {
		return { bestCorrelation: 0, peakIndex };
	}

	protected override checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode {
		const correlationThreshold = fastMode ? 8192 : TimeStretch.CORRELATION_THRESHOLD;
		if (bestCorrelation > correlationThreshold || !activeSpeech) {
			const numChannels = this.numChannels;
			const samples15Ms = this.fsMult * 120;

			if (fastMode) {
				peakIndex = Math.trunc(samples15Ms / peakIndex) * peakIndex;
			}

			const cutStart = samples15Ms * numChannels;
			const cutEnd = (samples15Ms + peakIndex) * numChannels;
			output.pushBackInterleaved(input.subarray(0, cutStart));
			const overlap = new AudioMultiVector(numChannels);
			overlap.pushBackInterleaved(input.subarray(cutStart, cutEnd));
			output.crossFade(overlap, peakIndex);
			output.pushBackInterleaved(input.subarray(cutEnd, inputLength));

			if (activeSpeech) {
				return "success";
			}
			return "successLowEnergy";
		}
		output.pushBackInterleaved(input.subarray(0, inputLength));
		return "noStretch";
	}
}
