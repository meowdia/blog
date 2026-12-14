// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { Accelerate } from "./accelerate.ts";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import { expandOverlapSamples } from "./expand.ts";
import type { Stretcher } from "./jitter-buffer.ts";
import { PreemptiveExpand } from "./preemptive-expand.ts";
import type { StretchResult } from "./time-stretch.ts";

const MAX_CHANGE_MS = 16;
const NOISE_HISTORY_SAMPLES = 256;

function toInt16(block: readonly Float32Array[], length: number) {
	const channels = block.length;
	const out = new Int16Array(length * channels);
	for (let channel = 0; channel < channels; channel++) {
		const samples = block[channel] as Float32Array;
		for (let i = 0; i < length; i++) {
			out[i * channels + channel] = Math.max(-32768, Math.min(32767, Math.round((samples[i] as number) * 32768)));
		}
	}
	return out;
}

function stretchedAudio({ returnCode }: StretchResult, vector: AudioMultiVector) {
	if (returnCode !== "success" && returnCode !== "successLowEnergy") {
		return undefined;
	}
	const length = vector.size;
	return Array.from({ length: vector.channels }, (_, channel) => {
		const source = vector.channel(channel);
		const out = new Float32Array(length);
		for (let i = 0; i < length; i++) {
			out[i] = source.get(i) / 32768;
		}
		return out;
	});
}

export class NetEqStretcher implements Stretcher {
	readonly requiredSamples: number;
	readonly maxChange: number;
	#channels: number;
	#backgroundNoise: BackgroundNoise;
	#accelerate: Accelerate;
	#preemptiveExpand: PreemptiveExpand;
	#history: AudioMultiVector;

	constructor(sampleRate: number, channels: number) {
		if (sampleRate !== 8000 && sampleRate !== 16000 && sampleRate !== 32000 && sampleRate !== 48000) {
			throw new RangeError("NetEq's stretching runs at 8000, 16000, 32000 or 48000 Hz");
		}
		this.#channels = channels;
		this.requiredSamples = (30 * sampleRate) / 1000;
		this.maxChange = (MAX_CHANGE_MS * sampleRate) / 1000;
		this.#backgroundNoise = new BackgroundNoise(channels);
		this.#accelerate = new Accelerate(sampleRate, channels, this.#backgroundNoise);
		this.#preemptiveExpand = new PreemptiveExpand(
			sampleRate,
			channels,
			this.#backgroundNoise,
			expandOverlapSamples(sampleRate),
		);
		this.#history = new AudioMultiVector(channels, NOISE_HISTORY_SAMPLES);
	}

	accelerate(block: readonly Float32Array[], fast: boolean) {
		const length = block[0]?.length ?? 0;
		const output = new AudioMultiVector(this.#channels);
		const result = this.#accelerate.process(toInt16(block, length), length * this.#channels, fast, output);
		return stretchedAudio(result, output);
	}

	expand(block: readonly Float32Array[], played: number) {
		const length = block[0]?.length ?? 0;
		const output = new AudioMultiVector(this.#channels);
		const result = this.#preemptiveExpand.process(toInt16(block, length), length * this.#channels, played, output);
		return stretchedAudio(result, output);
	}

	played(output: readonly Float32Array[], stretched: boolean) {
		const length = output[0]?.length ?? 0;
		this.#history.pushBackInterleaved(toInt16(output, length));
		if (this.#history.size > NOISE_HISTORY_SAMPLES) {
			this.#history.popFront(this.#history.size - NOISE_HISTORY_SAMPLES);
		}
		if (!stretched) {
			this.#backgroundNoise.update(this.#history);
		}
	}
}
