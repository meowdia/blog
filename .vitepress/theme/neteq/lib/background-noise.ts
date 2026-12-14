// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/background_noise.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { AudioMultiVector } from "./audio-multi-vector.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import {
	affineTransformVector,
	dotProductWithScale,
	filterARFastQ12,
	filterMAFastQ12,
	levinsonDurbin,
	normW32,
	shiftW32,
	sqrtFloor,
} from "./spl.ts";

const MAX_LPC_ORDER = 8;
const MAX_SAMPLE_RATE = 48000;
const THRESHOLD_INCREMENT = 229;
const VEC_LEN = 256;
const LOG_VEC_LEN = 8;
const RESIDUAL_LENGTH = 64;
const LOG_RESIDUAL_LENGTH = 6;

class ChannelParameters {
	energy = 2500;
	maxEnergy = 0;
	energyUpdateThreshold = 500000;
	lowEnergyUpdateThreshold = 0;
	readonly filterState = new Int16Array(MAX_LPC_ORDER);
	readonly filter = new Int16Array(MAX_LPC_ORDER + 1);
	muteFactor = 0;
	scale = 20000;
	scaleShift = 24;

	constructor() {
		this.reset();
	}

	reset() {
		this.energy = 2500;
		this.maxEnergy = 0;
		this.energyUpdateThreshold = 500000;
		this.lowEnergyUpdateThreshold = 0;
		this.filterState.fill(0);
		this.filter.fill(0);
		this.filter[0] = 4096;
		this.muteFactor = 0;
		this.scale = 20000;
		this.scaleShift = 24;
	}
}

export class BackgroundNoise {
	static readonly MAX_LPC_ORDER = MAX_LPC_ORDER;

	readonly #numChannels: number;
	private readonly channelParameters: readonly ChannelParameters[];
	#initialized = false;
	readonly #scaledRandomVector = new Int16Array((MAX_SAMPLE_RATE / 8000) * 125);

	constructor(numChannels: number) {
		this.#numChannels = numChannels;
		this.channelParameters = Array.from({ length: numChannels }, () => new ChannelParameters());
		this.reset();
	}

	reset() {
		this.#initialized = false;
		for (const parameters of this.channelParameters) {
			parameters.reset();
		}
	}

	update(syncBuffer: AudioMultiVector) {
		let filterParamsSaved = false;
		const autoCorrelation = new Int32Array(MAX_LPC_ORDER + 1);
		const filterOutput = new Int16Array(MAX_LPC_ORDER + RESIDUAL_LENGTH);
		const reflectionCoefficients = new Int16Array(MAX_LPC_ORDER);
		const lpcCoefficients = new Int16Array(MAX_LPC_ORDER + 1);

		for (let channelIx = 0; channelIx < this.#numChannels; ++channelIx) {
			const parameters = this.#parameters(channelIx);
			const tempSignalArray = new Int16Array(VEC_LEN + MAX_LPC_ORDER);
			const tempSignal = tempSignalArray.subarray(MAX_LPC_ORDER);
			syncBuffer.channel(channelIx).copyTo(VEC_LEN, syncBuffer.size - VEC_LEN, tempSignal);
			const sampleEnergy = this.#calculateAutoCorrelation(tempSignal, VEC_LEN, autoCorrelation);

			if (sampleEnergy < parameters.energyUpdateThreshold) {
				if ((autoCorrelation[0] ?? 0) <= 0) {
					return filterParamsSaved;
				}

				parameters.energyUpdateThreshold = Math.max(sampleEnergy, 1);
				parameters.lowEnergyUpdateThreshold = 0;

				if (levinsonDurbin(autoCorrelation, lpcCoefficients, reflectionCoefficients, MAX_LPC_ORDER) !== 1) {
					return filterParamsSaved;
				}

				filterMAFastQ12(
					tempSignal.subarray(VEC_LEN - RESIDUAL_LENGTH),
					filterOutput,
					lpcCoefficients,
					MAX_LPC_ORDER + 1,
					RESIDUAL_LENGTH,
				);
				const residualEnergy = dotProductWithScale(filterOutput, filterOutput, RESIDUAL_LENGTH, 0);

				if (sampleEnergy > 0 && 5 * residualEnergy >= 16 * sampleEnergy) {
					this.#saveParameters(
						channelIx,
						lpcCoefficients,
						tempSignal.subarray(VEC_LEN - MAX_LPC_ORDER),
						sampleEnergy,
						residualEnergy,
					);
					filterParamsSaved = true;
				}
			} else {
				this.#incrementEnergyThreshold(channelIx, sampleEnergy);
			}
		}
		return filterParamsSaved;
	}

	generateBackgroundNoise(
		randomVector: Int16Array,
		channel: number,
		_muteSlope: number,
		_tooManyExpands: boolean,
		numNoiseSamples: number,
		buffer: Int16Array,
	) {
		const noiseLpcOrder = MAX_LPC_ORDER;
		const scaledRandomVector = this.#scaledRandomVector;
		const noiseSamples = buffer.subarray(noiseLpcOrder);
		if (this.#initialized) {
			buffer.set(this.filterState(channel), 0);

			let dcOffset = 0;
			if (this.scaleShift(channel) > 1) {
				dcOffset = 1 << (this.scaleShift(channel) - 1);
			}

			affineTransformVector(
				scaledRandomVector,
				randomVector,
				this.scale(channel),
				dcOffset,
				this.scaleShift(channel),
				numNoiseSamples,
			);

			filterARFastQ12(scaledRandomVector, noiseSamples, this.filter(channel), noiseLpcOrder + 1, numNoiseSamples);

			this.setFilterState(channel, buffer.subarray(numNoiseSamples, numNoiseSamples + noiseLpcOrder));

			const bgnMuteFactor = this.muteFactor(channel);
			if (bgnMuteFactor < 16384) {
				affineTransformVector(noiseSamples, noiseSamples, bgnMuteFactor, 8192, 14, numNoiseSamples);
			}
			this.setMuteFactor(channel, bgnMuteFactor);
		} else {
			noiseSamples.fill(0, 0, numNoiseSamples);
		}
	}

	energy(channel: number) {
		return this.#parameters(channel).energy;
	}

	setMuteFactor(channel: number, value: number) {
		this.#parameters(channel).muteFactor = (value << 16) >> 16;
	}

	muteFactor(channel: number) {
		return this.#parameters(channel).muteFactor;
	}

	filter(channel: number) {
		return this.#parameters(channel).filter;
	}

	filterState(channel: number) {
		return this.#parameters(channel).filterState;
	}

	setFilterState(channel: number, input: Int16Array) {
		const length = Math.min(input.length, MAX_LPC_ORDER);
		this.#parameters(channel).filterState.set(input.subarray(0, length));
	}

	scale(channel: number) {
		return this.#parameters(channel).scale;
	}

	scaleShift(channel: number) {
		return this.#parameters(channel).scaleShift;
	}

	get initialized() {
		return this.#initialized;
	}

	#parameters(channel: number) {
		const parameters = this.channelParameters[channel];
		if (!parameters) {
			throw new RangeError(`There is no channel ${channel}`);
		}
		return parameters;
	}

	#calculateAutoCorrelation(signal: Int16Array, length: number, autoCorrelation: Int32Array) {
		const correlationStep = -1;
		const correlationScale = crossCorrelationWithAutoShift(
			signal,
			signal,
			length,
			MAX_LPC_ORDER + 1,
			correlationStep,
			autoCorrelation,
		);
		const energySampleShift = LOG_VEC_LEN - correlationScale;
		return (autoCorrelation[0] ?? 0) >> energySampleShift;
	}

	#incrementEnergyThreshold(channel: number, sampleEnergy: number) {
		const parameters = this.#parameters(channel);
		let tempEnergy = (THRESHOLD_INCREMENT * parameters.lowEnergyUpdateThreshold) >> 16;
		tempEnergy += THRESHOLD_INCREMENT * (parameters.energyUpdateThreshold & 0xff);
		tempEnergy += (THRESHOLD_INCREMENT * ((parameters.energyUpdateThreshold >> 8) & 0xff)) << 8;
		parameters.lowEnergyUpdateThreshold = (parameters.lowEnergyUpdateThreshold + tempEnergy) | 0;

		parameters.energyUpdateThreshold =
			(parameters.energyUpdateThreshold + THRESHOLD_INCREMENT * (parameters.energyUpdateThreshold >> 16)) | 0;
		parameters.energyUpdateThreshold =
			(parameters.energyUpdateThreshold + (parameters.lowEnergyUpdateThreshold >> 16)) | 0;
		parameters.lowEnergyUpdateThreshold = parameters.lowEnergyUpdateThreshold & 0xffff;

		parameters.maxEnergy = parameters.maxEnergy - (parameters.maxEnergy >> 10);
		if (sampleEnergy > parameters.maxEnergy) {
			parameters.maxEnergy = sampleEnergy;
		}

		const energyUpdateThreshold = (parameters.maxEnergy + 524288) >> 20;
		if (energyUpdateThreshold > parameters.energyUpdateThreshold) {
			parameters.energyUpdateThreshold = energyUpdateThreshold;
		}
	}

	#saveParameters(
		channel: number,
		lpcCoefficients: Int16Array,
		filterState: Int16Array,
		sampleEnergy: number,
		residualEnergy: number,
	) {
		const parameters = this.#parameters(channel);
		parameters.filter.set(lpcCoefficients.subarray(0, MAX_LPC_ORDER + 1));
		parameters.filterState.set(filterState.subarray(0, MAX_LPC_ORDER));
		parameters.energy = Math.max(sampleEnergy, 1);
		parameters.energyUpdateThreshold = parameters.energy;
		parameters.lowEnergyUpdateThreshold = 0;

		let normShift = normW32(residualEnergy) - 1;
		if (normShift & 0x1) {
			normShift -= 1;
		}
		residualEnergy = shiftW32(residualEnergy, normShift);

		parameters.scale = (sqrtFloor(residualEnergy) << 16) >> 16;
		parameters.scaleShift = 13 + Math.trunc((LOG_RESIDUAL_LENGTH + normShift) / 2);

		this.#initialized = true;
	}
}
