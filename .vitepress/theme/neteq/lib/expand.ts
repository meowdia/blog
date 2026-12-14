// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/expand.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import { DspHelper } from "./dsp-helper.ts";
import { RandomVector } from "./random-vector.ts";
import {
	absW16,
	affineTransformVector,
	crossCorrelation,
	divW32W16,
	dotProductWithScale,
	downsampleFast,
	filterARFastQ12,
	filterMAFastQ12,
	getSizeInBits,
	levinsonDurbin,
	maxAbsValueW16,
	maxAbsValueW32,
	maxIndexW32,
	normW32,
	scaleAndAddVectorsWithRound,
	shiftW32,
	sqrtFloor,
	vectorBitShiftW16,
	vectorBitShiftW32ToW16,
	WORD16_MAX,
	WORD32_MAX,
	WORD32_MIN,
} from "./spl.ts";
import type { StatisticsCalculator } from "./statistics-calculator.ts";
import type { SyncBuffer } from "./sync-buffer.ts";

const UNVOICED_LPC_ORDER = 6;
const NUM_CORRELATION_CANDIDATES = 3;
const DISTORTION_LENGTH = 20;
const LPC_ANALYSIS_LENGTH = 160;
const MAX_SAMPLE_RATE = 48000;
const NUM_LAGS = 3;
const NOISE_LPC_ORDER = BackgroundNoise.MAX_LPC_ORDER;
const RANDOM_VECTOR_LENGTH = (MAX_SAMPLE_RATE / 8000) * 120 + 30;
const MAX_LAG_SAMPLES = (MAX_SAMPLE_RATE / 8000) * 125;
const TEMP_DATA_SIZE = 3600;

export function expandOverlapSamples(sampleRateHz: number) {
	return (5 * sampleRateHz) / 8000;
}

const w16 = (x: number) => (x << 16) >> 16;

class ChannelParameters {
	muteFactor = 16384;
	readonly arFilter = new Int16Array(UNVOICED_LPC_ORDER + 1);
	readonly arFilterState = new Int16Array(UNVOICED_LPC_ORDER);
	arGain = 0;
	arGainScale = 0;
	voiceMixFactor = 0;
	currentVoiceMixFactor = 0;
	readonly expandVector0 = new AudioVector();
	readonly expandVector1 = new AudioVector();
	onset = false;
	muteSlope = 0;
}

export class Expand {
	protected static readonly MAX_CONSECUTIVE_EXPANDS = 200;

	protected readonly randomVector: RandomVector;
	protected readonly syncBuffer: SyncBuffer;
	protected firstExpand = true;
	protected readonly fsHz: number;
	protected readonly numChannels: number;
	protected consecutiveExpands = 0;

	private readonly backgroundNoise: BackgroundNoise;
	private readonly statistics: StatisticsCalculator;
	readonly #overlapLength: number;
	#maxLag = 0;
	private readonly expandLags = [0, 0, 0];
	private lagIndexDirection = 0;
	private currentLagIndex = 0;
	private stopMuting = false;
	private expandDurationSamples = 0;
	private readonly channelParameters: readonly ChannelParameters[];

	readonly #randomVectorScratch = new Int16Array(RANDOM_VECTOR_LENGTH);
	readonly #scaledRandomVector = new Int16Array(MAX_LAG_SAMPLES);
	readonly #tempData = new Int16Array(TEMP_DATA_SIZE);
	readonly #unvoicedArrayMemory = new Int16Array(NOISE_LPC_ORDER + MAX_LAG_SAMPLES);

	constructor(
		backgroundNoise: BackgroundNoise,
		syncBuffer: SyncBuffer,
		randomVector: RandomVector,
		statistics: StatisticsCalculator,
		fsHz: number,
		numChannels: number,
	) {
		if (fsHz !== 8000 && fsHz !== 16000 && fsHz !== 32000 && fsHz !== 48000) {
			throw new RangeError("Expand runs at 8000, 16000, 32000 or 48000 Hz");
		}
		if (!(numChannels > 0)) {
			throw new RangeError("Expand needs at least one channel");
		}
		this.randomVector = randomVector;
		this.syncBuffer = syncBuffer;
		this.fsHz = fsHz;
		this.numChannels = numChannels;
		this.backgroundNoise = backgroundNoise;
		this.statistics = statistics;
		this.#overlapLength = expandOverlapSamples(fsHz);
		this.channelParameters = Array.from({ length: numChannels }, () => new ChannelParameters());
		this.#reset();
	}

	reset() {
		this.#reset();
	}

	#reset() {
		this.firstExpand = true;
		this.consecutiveExpands = 0;
		this.#maxLag = 0;
		for (const parameters of this.channelParameters) {
			parameters.expandVector0.clear();
			parameters.expandVector1.clear();
		}
	}

	process(output: AudioMultiVector): number {
		const randomVector = this.#randomVectorScratch;
		const scaledRandomVector = this.#scaledRandomVector;
		const tempData = this.#tempData;
		const voicedVectorStorage = tempData;
		const voicedVector = tempData.subarray(this.#overlapLength);
		const unvoicedArrayMemory = this.#unvoicedArrayMemory;
		const unvoicedVector = unvoicedArrayMemory.subarray(UNVOICED_LPC_ORDER);
		const noiseVector = unvoicedArrayMemory.subarray(NOISE_LPC_ORDER);

		const fsMult = this.fsHz / 8000;

		if (this.firstExpand) {
			this.analyzeSignal(randomVector);
			this.firstExpand = false;
			this.expandDurationSamples = 0;
		} else {
			this.generateRandomVector(2, this.#maxLag, randomVector);
		}

		this.#updateLagIndex();

		const expansionVectorLength = this.#maxLag + this.#overlapLength;
		const currentLag = this.expandLags[this.currentLagIndex] ?? 0;
		const expansionVectorPosition = expansionVectorLength - currentLag - this.#overlapLength;
		const expansionTempLength = currentLag + this.#overlapLength;
		for (let channelIx = 0; channelIx < this.numChannels; ++channelIx) {
			const parameters = this.#parameters(channelIx);
			if (this.currentLagIndex === 0) {
				parameters.expandVector0.copyTo(expansionTempLength, expansionVectorPosition, voicedVectorStorage);
			} else if (this.currentLagIndex === 1) {
				const temp0 = new Int16Array(expansionTempLength);
				parameters.expandVector0.copyTo(expansionTempLength, expansionVectorPosition, temp0);
				const temp1 = new Int16Array(expansionTempLength);
				parameters.expandVector1.copyTo(expansionTempLength, expansionVectorPosition, temp1);
				scaleAndAddVectorsWithRound(temp0, 3, temp1, 1, 2, voicedVectorStorage, expansionTempLength);
			} else if (this.currentLagIndex === 2) {
				const temp0 = new Int16Array(expansionTempLength);
				parameters.expandVector0.copyTo(expansionTempLength, expansionVectorPosition, temp0);
				const temp1 = new Int16Array(expansionTempLength);
				parameters.expandVector1.copyTo(expansionTempLength, expansionVectorPosition, temp1);
				scaleAndAddVectorsWithRound(temp0, 1, temp1, 1, 1, voicedVectorStorage, expansionTempLength);
			}

			let mutingWindow: number;
			let mutingWindowIncrement: number;
			let unmutingWindow: number;
			let unmutingWindowIncrement: number;
			if (this.fsHz === 8000) {
				mutingWindow = DspHelper.MUTE_FACTOR_START_8KHZ;
				mutingWindowIncrement = DspHelper.MUTE_FACTOR_INCREMENT_8KHZ;
				unmutingWindow = DspHelper.UNMUTE_FACTOR_START_8KHZ;
				unmutingWindowIncrement = DspHelper.UNMUTE_FACTOR_INCREMENT_8KHZ;
			} else if (this.fsHz === 16000) {
				mutingWindow = DspHelper.MUTE_FACTOR_START_16KHZ;
				mutingWindowIncrement = DspHelper.MUTE_FACTOR_INCREMENT_16KHZ;
				unmutingWindow = DspHelper.UNMUTE_FACTOR_START_16KHZ;
				unmutingWindowIncrement = DspHelper.UNMUTE_FACTOR_INCREMENT_16KHZ;
			} else if (this.fsHz === 32000) {
				mutingWindow = DspHelper.MUTE_FACTOR_START_32KHZ;
				mutingWindowIncrement = DspHelper.MUTE_FACTOR_INCREMENT_32KHZ;
				unmutingWindow = DspHelper.UNMUTE_FACTOR_START_32KHZ;
				unmutingWindowIncrement = DspHelper.UNMUTE_FACTOR_INCREMENT_32KHZ;
			} else {
				mutingWindow = DspHelper.MUTE_FACTOR_START_48KHZ;
				mutingWindowIncrement = DspHelper.MUTE_FACTOR_INCREMENT_48KHZ;
				unmutingWindow = DspHelper.UNMUTE_FACTOR_START_48KHZ;
				unmutingWindowIncrement = DspHelper.UNMUTE_FACTOR_INCREMENT_48KHZ;
			}

			if (parameters.muteFactor > 819 && parameters.currentVoiceMixFactor > 8192) {
				const channel = this.syncBuffer.channel(channelIx);
				const startIx = this.syncBuffer.size - this.#overlapLength;
				for (let i = 0; i < this.#overlapLength; i++) {
					const voiced = (parameters.muteFactor * (voicedVectorStorage[i] ?? 0)) >> 14;
					channel.set(startIx + i, (channel.get(startIx + i) * mutingWindow + voiced * unmutingWindow + 16384) >> 15);
					mutingWindow = w16(mutingWindow + mutingWindowIncrement);
					unmutingWindow = w16(unmutingWindow + unmutingWindowIncrement);
				}
			}

			unvoicedArrayMemory.set(parameters.arFilterState, 0);
			let addConstant = 0;
			if (parameters.arGainScale > 0) {
				addConstant = 1 << (parameters.arGainScale - 1);
			}
			affineTransformVector(
				scaledRandomVector,
				randomVector,
				parameters.arGain,
				addConstant,
				parameters.arGainScale,
				currentLag,
			);
			filterARFastQ12(scaledRandomVector, unvoicedVector, parameters.arFilter, UNVOICED_LPC_ORDER + 1, currentLag);
			parameters.arFilterState.set(unvoicedVector.subarray(currentLag - UNVOICED_LPC_ORDER, currentLag));

			let tempShift = 31 - normW32(this.#maxLag) - 5;
			let mixFactorIncrement = w16(256 >> tempShift);
			if (this.stopMuting) {
				mixFactorIncrement = 0;
			}

			tempShift = 8 - tempShift;
			const mixDifference = (parameters.currentVoiceMixFactor - parameters.voiceMixFactor) >> tempShift;
			const tempLength = mixDifference < 0 ? currentLag : Math.min(mixDifference, currentLag);
			parameters.currentVoiceMixFactor = DspHelper.crossFade(
				voicedVector,
				unvoicedVector,
				tempLength,
				parameters.currentVoiceMixFactor,
				mixFactorIncrement,
				tempData,
			);

			if (tempLength < currentLag) {
				if (mixFactorIncrement !== 0) {
					parameters.currentVoiceMixFactor = parameters.voiceMixFactor;
				}
				const tempScale = w16(16384 - parameters.currentVoiceMixFactor);
				scaleAndAddVectorsWithRound(
					voicedVector.subarray(tempLength),
					parameters.currentVoiceMixFactor,
					unvoicedVector.subarray(tempLength),
					tempScale,
					14,
					tempData.subarray(tempLength),
					currentLag - tempLength,
				);
			}

			if (this.consecutiveExpands === 3) {
				parameters.muteSlope = Math.max(parameters.muteSlope, Math.trunc(1049 / fsMult));
			}
			if (this.consecutiveExpands === 7) {
				parameters.muteSlope = Math.max(parameters.muteSlope, Math.trunc(2097 / fsMult));
			}

			if (this.consecutiveExpands !== 0 || !parameters.onset) {
				affineTransformVector(tempData, tempData, parameters.muteFactor, 8192, 14, currentLag);

				if (!this.stopMuting) {
					DspHelper.muteSignal(tempData, parameters.muteSlope, currentLag);

					let gain = w16(16384 - Math.floor((currentLag * parameters.muteSlope + 8192) / 64));
					gain = w16((Math.imul(gain, parameters.muteFactor) + 8192) >> 14);

					if (this.consecutiveExpands > 3 && gain >= parameters.muteFactor) {
						parameters.muteFactor = 0;
					} else {
						parameters.muteFactor = gain;
					}
				}
			}

			this.backgroundNoise.generateBackgroundNoise(
				randomVector,
				channelIx,
				parameters.muteSlope,
				this.tooManyExpands(),
				currentLag,
				unvoicedArrayMemory,
			);

			for (let i = 0; i < currentLag; i++) {
				tempData[i] = (tempData[i] ?? 0) + (noiseVector[i] ?? 0);
			}
			if (channelIx === 0) {
				output.assertSize(currentLag);
			}
			output.channel(channelIx).overwriteAt(tempData, currentLag, 0);
		}

		this.consecutiveExpands =
			this.consecutiveExpands >= Expand.MAX_CONSECUTIVE_EXPANDS
				? Expand.MAX_CONSECUTIVE_EXPANDS
				: this.consecutiveExpands + 1;
		this.expandDurationSamples += output.size;
		this.expandDurationSamples = Math.min(this.expandDurationSamples, this.fsHz * 2);
		return 0;
	}

	setParametersForNormalAfterExpand() {
		this.currentLagIndex = 0;
		this.lagIndexDirection = 0;
		this.stopMuting = true;
		this.statistics.logDelayedPacketOutageEvent(this.expandDurationSamples, this.fsHz);
		this.statistics.endExpandEvent(this.fsHz);
	}

	setParametersForMergeAfterExpand() {
		this.currentLagIndex = -1;
		this.lagIndexDirection = 1;
		this.stopMuting = true;
		this.statistics.endExpandEvent(this.fsHz);
	}

	muteFactor(channel: number) {
		return this.#parameters(channel).muteFactor;
	}

	get muted() {
		if (this.firstExpand || this.stopMuting) {
			return false;
		}
		for (const parameters of this.channelParameters) {
			if (parameters.muteFactor !== 0) {
				return false;
			}
		}
		return true;
	}

	get overlapLength() {
		return this.#overlapLength;
	}

	get maxLag() {
		return this.#maxLag;
	}

	protected generateRandomVector(seedIncrement: number, length: number, randomVector: Int16Array) {
		let samplesGenerated = 0;
		const maxRandSamples = RandomVector.RANDOM_TABLE_SIZE;
		while (samplesGenerated < length) {
			const randLength = Math.min(length - samplesGenerated, maxRandSamples);
			this.randomVector.increaseSeedIncrement(seedIncrement);
			this.randomVector.generate(randLength, randomVector.subarray(samplesGenerated));
			samplesGenerated += randLength;
		}
	}

	protected initializeForAnExpandPeriod() {
		this.lagIndexDirection = 1;
		this.currentLagIndex = -1;
		this.stopMuting = false;
		this.randomVector.seedIncrement = 1;
		this.consecutiveExpands = 0;
		for (let ix = 0; ix < this.numChannels; ++ix) {
			const parameters = this.#parameters(ix);
			parameters.currentVoiceMixFactor = 16384;
			parameters.muteFactor = 16384;
			this.backgroundNoise.setMuteFactor(ix, 0);
		}
	}

	protected tooManyExpands() {
		return this.consecutiveExpands >= Expand.MAX_CONSECUTIVE_EXPANDS;
	}

	protected analyzeSignal(randomVector: Int16Array) {
		const autoCorrelation = new Int32Array(UNVOICED_LPC_ORDER + 1);
		const reflectionCoeff = new Int16Array(UNVOICED_LPC_ORDER);
		const correlationVector = new Int16Array((MAX_SAMPLE_RATE / 8000) * 102);
		const bestCorrelationIndex = [0, 0, 0];
		const bestCorrelation = [0, 0, 0];
		const bestDistortionIndex = [0, 0, 0];
		const bestDistortion = new Int16Array(NUM_CORRELATION_CANDIDATES);
		const correlationVector2 = new Int32Array((99 * MAX_SAMPLE_RATE) / 8000 + 1);
		const bestDistortionW32 = new Int32Array(NUM_CORRELATION_CANDIDATES);
		const unvoicedArrayMemory = new Int16Array(NOISE_LPC_ORDER + MAX_LAG_SAMPLES);
		const unvoicedVector = unvoicedArrayMemory.subarray(UNVOICED_LPC_ORDER);

		const fsMult = this.fsHz / 8000;

		const fsMult4 = fsMult * 4;
		const fsMult20 = fsMult * 20;
		const fsMult120 = fsMult * 120;
		const fsMultDistLen = fsMult * DISTORTION_LENGTH;
		const fsMultLpcAnalysisLen = fsMult * LPC_ANALYSIS_LENGTH;

		const signalLength = 256 * fsMult;

		const audioHistoryPosition = this.syncBuffer.size - signalLength;
		const audioHistory = new Int16Array(signalLength);
		this.syncBuffer.channel(0).copyTo(signalLength, audioHistoryPosition, audioHistory);

		this.initializeForAnExpandPeriod();

		let correlationLength = 51;
		this.#correlation(audioHistory, signalLength, correlationVector);

		DspHelper.peakDetection(
			correlationVector,
			correlationLength,
			NUM_CORRELATION_CANDIDATES,
			fsMult,
			bestCorrelationIndex,
			bestCorrelation,
		);

		for (let i = 0; i < NUM_CORRELATION_CANDIDATES; i++) {
			bestCorrelationIndex[i] = (bestCorrelationIndex[i] ?? 0) + fsMult20;
		}

		let distortionScale = 0;
		for (let i = 0; i < NUM_CORRELATION_CANDIDATES; i++) {
			const correlationIndex = bestCorrelationIndex[i] ?? 0;
			const minIndex = Math.max(fsMult20, correlationIndex - fsMult4);
			const maxIndex = Math.min(fsMult120 - 1, correlationIndex + fsMult4);
			const distortion = DspHelper.minDistortion(
				audioHistory.subarray(signalLength - fsMultDistLen),
				minIndex,
				maxIndex,
				fsMultDistLen,
			);
			bestDistortionIndex[i] = distortion.bestIndex;
			bestDistortionW32[i] = distortion.distortionValue;
			distortionScale = Math.max(16 - normW32(distortion.distortionValue), distortionScale);
		}
		vectorBitShiftW32ToW16(bestDistortion, NUM_CORRELATION_CANDIDATES, bestDistortionW32, distortionScale);

		let bestRatio = WORD32_MIN;
		let bestIndex = -1;
		for (let i = 0; i < NUM_CORRELATION_CANDIDATES; ++i) {
			const correlation = bestCorrelation[i] ?? 0;
			const distortion = bestDistortion[i] ?? 0;
			let ratio: number;
			if (distortion > 0) {
				ratio = Math.trunc((correlation * 65536) / distortion);
			} else if (correlation === 0) {
				ratio = 0;
			} else {
				ratio = WORD32_MAX;
			}
			if (ratio > bestRatio) {
				bestIndex = i;
				bestRatio = ratio;
			}
		}

		const distortionLag = bestDistortionIndex[bestIndex] ?? 0;
		const correlationLag = bestCorrelationIndex[bestIndex] ?? 0;
		this.#maxLag = Math.max(distortionLag, correlationLag);

		correlationLength = Math.max(Math.min(distortionLag + 10, fsMult120), 60 * fsMult);

		const startIndex = Math.min(distortionLag, correlationLag);
		const correlationLags = absW16(w16(distortionLag - correlationLag)) + 1;

		for (let channelIx = 0; channelIx < this.numChannels; ++channelIx) {
			const parameters = this.#parameters(channelIx);
			if (channelIx > 0) {
				this.syncBuffer.channel(channelIx).copyTo(signalLength, audioHistoryPosition, audioHistory);
			}

			const signalMax = maxAbsValueW16(
				audioHistory.subarray(signalLength - correlationLength - startIndex - correlationLags),
				correlationLength + startIndex + correlationLags - 1,
			);
			let correlationScale = 31 - normW32(signalMax * signalMax) + (31 - normW32(correlationLength)) - 31;
			correlationScale = Math.max(0, correlationScale);

			crossCorrelation(
				correlationVector2,
				audioHistory.subarray(signalLength - correlationLength),
				audioHistory.subarray(signalLength - correlationLength - startIndex),
				correlationLength,
				correlationLags,
				correlationScale,
				-1,
			);

			let maxIndex = maxIndexW32(correlationVector2, correlationLags);
			let maxCorrelation = correlationVector2[maxIndex] ?? 0;
			maxIndex = maxIndex + startIndex;

			const recent = audioHistory.subarray(signalLength - correlationLength);
			let energy1 = dotProductWithScale(recent, recent, correlationLength, correlationScale);
			const lagged = audioHistory.subarray(signalLength - correlationLength - maxIndex);
			let energy2 = dotProductWithScale(lagged, lagged, correlationLength, correlationScale);

			let corrCoefficient: number;
			if (energy1 > 0 && energy2 > 0) {
				let energy1Scale = Math.max(16 - normW32(energy1), 0);
				const energy2Scale = Math.max(16 - normW32(energy2), 0);
				if ((energy1Scale + energy2Scale) & 1) {
					energy1Scale += 1;
				}
				const scaledEnergy1 = energy1 >> energy1Scale;
				const scaledEnergy2 = energy2 >> energy2Scale;
				const sqrtEnergyProduct = w16(sqrtFloor(Math.imul(scaledEnergy1, scaledEnergy2)));
				const ccShift = 14 - ((energy1Scale + energy2Scale) >> 1);
				maxCorrelation = shiftW32(maxCorrelation, ccShift);
				corrCoefficient = divW32W16(maxCorrelation, sqrtEnergyProduct);
				corrCoefficient = Math.min(16384, corrCoefficient);
			} else {
				corrCoefficient = 0;
			}

			const expansionLength = this.#maxLag + this.#overlapLength;
			const vector1 = audioHistory.subarray(signalLength - expansionLength);
			const vector2 = audioHistory.subarray(signalLength - expansionLength - distortionLag);
			energy1 = dotProductWithScale(vector1, vector1, expansionLength, correlationScale);
			energy2 = dotProductWithScale(vector2, vector2, expansionLength, correlationScale);
			let amplitudeRatio: number;
			if (Math.trunc(energy1 / 4) < energy2 && energy1 > Math.trunc(energy2 / 4)) {
				const scaledEnergy2 = Math.max(16 - normW32(energy2), 0);
				const scaledEnergy1 = scaledEnergy2 - 13;
				const energyRatio = divW32W16(shiftW32(energy1, -scaledEnergy1), w16(energy2 >> scaledEnergy2));
				amplitudeRatio = w16(sqrtFloor(energyRatio << 13));
				parameters.expandVector0.clear();
				parameters.expandVector0.pushBack(vector1, expansionLength);
				parameters.expandVector1.clear();
				if (parameters.expandVector1.size < expansionLength) {
					parameters.expandVector1.extend(expansionLength - parameters.expandVector1.size);
				}
				const temp1 = new Int16Array(expansionLength);
				affineTransformVector(temp1, vector2, amplitudeRatio, 4096, 13, expansionLength);
				parameters.expandVector1.overwriteAt(temp1, expansionLength, 0);
			} else {
				parameters.expandVector0.clear();
				parameters.expandVector0.pushBack(vector1, expansionLength);
				parameters.expandVector0.copyTo(parameters.expandVector1);
				if (Math.trunc(energy1 / 4) < energy2 || energy2 === 0) {
					amplitudeRatio = 4096;
				} else {
					amplitudeRatio = 16384;
				}
			}

			if (distortionLag === correlationLag) {
				this.expandLags[0] = distortionLag;
				this.expandLags[1] = distortionLag;
				this.expandLags[2] = distortionLag;
			} else {
				this.expandLags[0] = distortionLag;
				this.expandLags[1] = Math.floor((distortionLag + correlationLag) / 2);
				if (distortionLag > correlationLag) {
					this.expandLags[2] = Math.floor((distortionLag + correlationLag - 1) / 2);
				} else {
					this.expandLags[2] = Math.floor((distortionLag + correlationLag + 1) / 2);
				}
			}

			const tempIndex = signalLength - fsMultLpcAnalysisLen - UNVOICED_LPC_ORDER;
			const tempSignal = new Int16Array(fsMultLpcAnalysisLen + UNVOICED_LPC_ORDER);
			tempSignal.set(
				audioHistory.subarray(tempIndex + UNVOICED_LPC_ORDER, tempIndex + UNVOICED_LPC_ORDER + fsMultLpcAnalysisLen),
				UNVOICED_LPC_ORDER,
			);
			const lpcSignal = tempSignal.subarray(UNVOICED_LPC_ORDER);
			crossCorrelationWithAutoShift(
				lpcSignal,
				lpcSignal,
				fsMultLpcAnalysisLen,
				UNVOICED_LPC_ORDER + 1,
				-1,
				autoCorrelation,
			);

			if ((autoCorrelation[0] ?? 0) > 0) {
				const stability = levinsonDurbin(autoCorrelation, parameters.arFilter, reflectionCoeff, UNVOICED_LPC_ORDER);

				if (stability !== 1) {
					parameters.arFilter[0] = 4096;
					parameters.arFilter.fill(0, 1, UNVOICED_LPC_ORDER + 1);
				}
			}

			if (channelIx === 0) {
				let noiseLength: number;
				if (distortionLag < 40) {
					noiseLength = 2 * distortionLag + 30;
				} else {
					noiseLength = distortionLag + 30;
				}
				if (noiseLength <= RandomVector.RANDOM_TABLE_SIZE) {
					randomVector.set(RandomVector.RANDOM_TABLE.subarray(0, noiseLength), 0);
				} else {
					randomVector.set(RandomVector.RANDOM_TABLE, 0);
					this.randomVector.increaseSeedIncrement(2);
					this.randomVector.generate(
						noiseLength - RandomVector.RANDOM_TABLE_SIZE,
						randomVector.subarray(RandomVector.RANDOM_TABLE_SIZE),
					);
				}
			}

			parameters.arFilterState.set(audioHistory.subarray(signalLength - UNVOICED_LPC_ORDER));
			unvoicedArrayMemory.set(audioHistory.subarray(signalLength - 128 - UNVOICED_LPC_ORDER, signalLength - 128), 0);
			filterMAFastQ12(
				audioHistory.subarray(signalLength - 128),
				unvoicedVector,
				parameters.arFilter,
				UNVOICED_LPC_ORDER + 1,
				128,
			);
			let unvoicedMaxAbs = maxAbsValueW16(unvoicedVector, 128);
			if (unvoicedMaxAbs === WORD16_MAX) {
				unvoicedMaxAbs += 1;
			}
			const unvoicedPrescale = Math.max(0, 2 * getSizeInBits(unvoicedMaxAbs) - 24);

			let unvoicedEnergy = dotProductWithScale(unvoicedVector, unvoicedVector, 128, unvoicedPrescale);

			let unvoicedScale = w16(normW32(unvoicedEnergy) - 3);
			unvoicedScale += (unvoicedScale & 0x1) ^ 0x1;
			unvoicedEnergy = shiftW32(unvoicedEnergy, unvoicedScale);
			const unvoicedGain = w16(sqrtFloor(unvoicedEnergy));
			parameters.arGainScale = w16(13 + Math.trunc((unvoicedScale + 7 - unvoicedPrescale) / 2));
			parameters.arGain = unvoicedGain;

			if (corrCoefficient > 7875) {
				const x1 = w16(corrCoefficient);
				const x2 = w16((x1 * x1) >> 14);
				const x3 = w16((x1 * x2) >> 14);
				let tempSum = -5179 * 16384;
				tempSum += 19931 * x1;
				tempSum += -16422 * x2;
				tempSum += 5776 * x3;
				parameters.voiceMixFactor = w16(Math.min(Math.trunc(tempSum / 4096), 16384));
				parameters.voiceMixFactor = Math.max(parameters.voiceMixFactor, 0);
			} else {
				parameters.voiceMixFactor = 0;
			}

			const slope = amplitudeRatio;
			if (slope > 12288) {
				const denom = Math.min(Math.floor((distortionLag * slope) / 256), WORD16_MAX);
				const tempRatio = divW32W16((slope - 8192) << 12, denom);
				if (slope > 14746) {
					parameters.muteSlope = Math.trunc((tempRatio + 1) / 2);
				} else {
					parameters.muteSlope = Math.trunc((tempRatio + 4) / 8);
				}
				parameters.onset = true;
			} else {
				parameters.muteSlope = divW32W16((8192 - slope) * 128, w16(distortionLag));
				if (parameters.voiceMixFactor <= 13107) {
					parameters.muteSlope = Math.max(Math.trunc(5243 / fsMult), parameters.muteSlope);
				} else if (slope > 8028) {
					parameters.muteSlope = 0;
				}
				parameters.onset = false;
			}
		}
	}

	#correlation(input: Int16Array, inputLength: number, output: Int16Array) {
		let filterCoefficients: Int16Array;
		let numCoefficients: number;
		let downsamplingFactor: number;
		if (this.fsHz === 8000) {
			numCoefficients = 3;
			downsamplingFactor = 2;
			filterCoefficients = DspHelper.DOWNSAMPLE_8KHZ_TBL;
		} else if (this.fsHz === 16000) {
			numCoefficients = 5;
			downsamplingFactor = 4;
			filterCoefficients = DspHelper.DOWNSAMPLE_16KHZ_TBL;
		} else if (this.fsHz === 32000) {
			numCoefficients = 7;
			downsamplingFactor = 8;
			filterCoefficients = DspHelper.DOWNSAMPLE_32KHZ_TBL;
		} else {
			numCoefficients = 7;
			downsamplingFactor = 12;
			filterCoefficients = DspHelper.DOWNSAMPLE_48KHZ_TBL;
		}

		const correlationStartLag = 10;
		const numCorrelationLags = 54;
		const correlationLength = 60;
		const downsampledLength = correlationStartLag + numCorrelationLags + correlationLength;
		const downsampledInput = new Int16Array(downsampledLength);
		const filterDelay = 0;
		downsampleFast(
			input.subarray(inputLength - downsampledLength * downsamplingFactor),
			downsampledLength * downsamplingFactor,
			downsampledInput,
			downsampledLength,
			filterCoefficients,
			numCoefficients,
			downsamplingFactor,
			filterDelay,
		);

		const maxValue = maxAbsValueW16(downsampledInput, downsampledLength);
		const normShift = w16(16 - normW32(maxValue));
		vectorBitShiftW16(downsampledInput, downsampledLength, downsampledInput, normShift);

		const correlation = new Int32Array(numCorrelationLags);
		crossCorrelationWithAutoShift(
			downsampledInput.subarray(downsampledLength - correlationLength),
			downsampledInput.subarray(downsampledLength - correlationLength - correlationStartLag),
			correlationLength,
			numCorrelationLags,
			-1,
			correlation,
		);

		const maxCorrelation = maxAbsValueW32(correlation, numCorrelationLags);
		const normShift2 = w16(Math.max(18 - normW32(maxCorrelation), 0));
		vectorBitShiftW32ToW16(output, numCorrelationLags, correlation, normShift2);
	}

	#updateLagIndex() {
		this.currentLagIndex = this.currentLagIndex + this.lagIndexDirection;
		if (this.currentLagIndex <= 0) {
			this.lagIndexDirection = 1;
		}
		if (this.currentLagIndex >= NUM_LAGS - 1) {
			this.lagIndexDirection = -1;
		}
	}

	#parameters(channel: number) {
		const parameters = this.channelParameters[channel];
		if (!parameters) {
			throw new RangeError(`There is no channel ${channel}`);
		}
		return parameters;
	}
}

export class ExpandFactory {
	create(
		backgroundNoise: BackgroundNoise,
		syncBuffer: SyncBuffer,
		randomVector: RandomVector,
		statistics: StatisticsCalculator,
		fsHz: number,
		numChannels: number,
	): Expand {
		return new Expand(backgroundNoise, syncBuffer, randomVector, statistics, fsHz, numChannels);
	}
}
