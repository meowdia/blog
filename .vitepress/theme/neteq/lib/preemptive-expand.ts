// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/preemptive_expand.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import { type StretchResult, type StretchReturnCode, TimeStretch } from "./time-stretch.ts";

export type { StretchResult, StretchReturnCode } from "./time-stretch.ts";

export class PreemptiveExpand extends TimeStretch {
	#oldDataLengthPerChannel = 0;
	readonly #overlapSamples: number;

	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise, overlapSamples: number) {
		super(sampleRateHz, numChannels, backgroundNoise);
		this.#overlapSamples = overlapSamples;
	}

	process(input: Int16Array, inputLength: number, oldDataLength: number, output: AudioMultiVector): StretchResult {
		this.#oldDataLengthPerChannel = oldDataLength;
		const K15MS = 120;
		const lengthPerChannel = Math.trunc(inputLength / this.numChannels);
		const newDataLimit = lengthPerChannel - this.#overlapSamples;
		if (
			this.numChannels === 0 ||
			lengthPerChannel < (2 * K15MS - 1) * this.fsMult ||
			(newDataLimit >= 0 && oldDataLength >= newDataLimit)
		) {
			output.pushBackInterleaved(input.subarray(0, inputLength));
			return { returnCode: "error", lengthChange: 0 };
		}
		return this.timeStretchProcess(input, inputLength, false, output);
	}

	protected override setParametersForPassiveSpeech(
		len: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number } {
		const newData = len - this.#oldDataLengthPerChannel;
		return { bestCorrelation: 0, peakIndex: newData >= 0 ? Math.min(peakIndex, newData) : peakIndex };
	}

	protected override checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		_fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode {
		const numChannels = this.numChannels;
		const samples15Ms = this.fsMult * 120;
		if (
			(bestCorrelation > TimeStretch.CORRELATION_THRESHOLD && this.#oldDataLengthPerChannel <= samples15Ms) ||
			!activeSpeech
		) {
			const unmodifiedLength = Math.max(this.#oldDataLengthPerChannel, samples15Ms);
			output.pushBackInterleaved(input.subarray(0, (unmodifiedLength + peakIndex) * numChannels));
			const overlap = new AudioMultiVector(numChannels);
			overlap.pushBackInterleaved(
				input.subarray((unmodifiedLength - peakIndex) * numChannels, unmodifiedLength * numChannels),
			);
			output.crossFade(overlap, peakIndex);
			output.pushBackInterleaved(input.subarray(unmodifiedLength * numChannels, inputLength));

			if (activeSpeech) {
				return "success";
			}
			return "successLowEnergy";
		}
		output.pushBackInterleaved(input.subarray(0, inputLength));
		return "noStretch";
	}
}
