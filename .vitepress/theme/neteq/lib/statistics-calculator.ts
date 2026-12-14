// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2013 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/statistics_calculator.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19, with the statistics structs of api/neteq/neteq.h.

import type { TickTimer } from "./tick-timer.ts";

export interface NetEqNetworkStatistics {
	currentBufferSizeMs: number;
	preferredBufferSizeMs: number;
	jitterPeaksFound: number;
	expandRate: number;
	speechExpandRate: number;
	preemptiveRate: number;
	accelerateRate: number;
	secondaryDecodedRate: number;
	secondaryDiscardedRate: number;
	meanWaitingTimeMs: number;
	medianWaitingTimeMs: number;
	minWaitingTimeMs: number;
	maxWaitingTimeMs: number;
}

export interface NetEqLifetimeStatistics {
	totalSamplesReceived: number;
	concealedSamples: number;
	concealmentEvents: number;
	jitterBufferDelayMs: number;
	jitterBufferEmittedCount: number;
	jitterBufferTargetDelayMs: number;
	jitterBufferMinimumDelayMs: number;
	insertedSamplesForDeceleration: number;
	removedSamplesForAcceleration: number;
	silentConcealedSamples: number;
	fecPacketsReceived: number;
	fecPacketsDiscarded: number;
	packetsDiscarded: number;
	delayedPacketOutageSamples: number;
	delayedPacketOutageEvents: number;
	relativePacketArrivalDelayMs: number;
	jitterBufferPacketsReceived: number;
	interruptionCount: number;
	totalInterruptionDurationMs: number;
	generatedNoiseSamples: number;
	totalProcessingDelayUs: number;
}

export interface NetEqOperationsAndState {
	preemptiveSamples: number;
	accelerateSamples: number;
	packetBufferFlushes: number;
	lastWaitingTimeMs: number;
	currentBufferSizeMs: number;
	currentFrameSizeMs: number;
	nextPacketAvailable: boolean;
}

const MAX_REPORT_PERIOD = 60;
const LEN_WAITING_TIMES = 100;
const INTERRUPTION_LEN_MS = 150;

const addIntToSizeTWithLowerCap = (a: number, b: number) => (a < 0 ? Math.max(b + a, 0) : b + a);

function divide(numerator: number, denominator: number) {
	const quotient = Math.floor(numerator / denominator);
	return quotient * denominator > numerator ? quotient - 1 : quotient;
}

function calculateQ14Ratio(numerator: number, denominator: number) {
	if (numerator === 0) {
		return 0;
	}
	if (numerator < denominator) {
		return Math.floor((numerator * 16384) / denominator);
	}
	return 1 << 14;
}

export class StatisticsCalculator {
	#lifetimeStats = StatisticsCalculator.emptyLifetimeStatistics();
	#jitterBufferDelayMs = 0n;
	#jitterBufferTargetDelayMs = 0n;
	#jitterBufferMinimumDelayMs = 0n;
	#totalProcessingDelayUs = 0n;
	#operationsAndState = StatisticsCalculator.emptyOperationsAndState();
	#concealedSamplesCorrection = 0;
	#silentConcealedSamplesCorrection = 0;
	#preemptiveSamples = 0;
	#accelerateSamples = 0;
	#expandedSpeechSamples = 0;
	#expandedNoiseSamples = 0;
	#concealedSamplesAtEventEnd = 0;
	#timestampsSinceLastReport = 0;
	#waitingTimes: number[] = [];
	#secondaryDecodedSamples = 0;
	#discardedSecondaryPackets = 0;
	#decodedOutputPlayed = false;

	// biome-ignore lint/complexity/noUselessConstructor: it takes upstream's arguments
	constructor(_tickTimer?: TickTimer) {}

	static emptyNetworkStatistics(): NetEqNetworkStatistics {
		return {
			currentBufferSizeMs: 0,
			preferredBufferSizeMs: 0,
			jitterPeaksFound: 0,
			expandRate: 0,
			speechExpandRate: 0,
			preemptiveRate: 0,
			accelerateRate: 0,
			secondaryDecodedRate: 0,
			secondaryDiscardedRate: 0,
			meanWaitingTimeMs: 0,
			medianWaitingTimeMs: 0,
			minWaitingTimeMs: 0,
			maxWaitingTimeMs: 0,
		};
	}

	static emptyLifetimeStatistics(): NetEqLifetimeStatistics {
		return {
			totalSamplesReceived: 0,
			concealedSamples: 0,
			concealmentEvents: 0,
			jitterBufferDelayMs: 0,
			jitterBufferEmittedCount: 0,
			jitterBufferTargetDelayMs: 0,
			jitterBufferMinimumDelayMs: 0,
			insertedSamplesForDeceleration: 0,
			removedSamplesForAcceleration: 0,
			silentConcealedSamples: 0,
			fecPacketsReceived: 0,
			fecPacketsDiscarded: 0,
			packetsDiscarded: 0,
			delayedPacketOutageSamples: 0,
			delayedPacketOutageEvents: 0,
			relativePacketArrivalDelayMs: 0,
			jitterBufferPacketsReceived: 0,
			interruptionCount: 0,
			totalInterruptionDurationMs: 0,
			generatedNoiseSamples: 0,
			totalProcessingDelayUs: 0,
		};
	}

	static emptyOperationsAndState(): NetEqOperationsAndState {
		return {
			preemptiveSamples: 0,
			accelerateSamples: 0,
			packetBufferFlushes: 0,
			lastWaitingTimeMs: 0,
			currentBufferSizeMs: 0,
			currentFrameSizeMs: 0,
			nextPacketAvailable: false,
		};
	}

	reset() {
		this.#preemptiveSamples = 0;
		this.#accelerateSamples = 0;
		this.#expandedSpeechSamples = 0;
		this.#expandedNoiseSamples = 0;
		this.#secondaryDecodedSamples = 0;
		this.#discardedSecondaryPackets = 0;
		this.#waitingTimes = [];
	}

	resetMcu() {
		this.#timestampsSinceLastReport = 0;
	}

	expandedVoiceSamples(numSamples: number, isNewConcealmentEvent: boolean) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedSpeechSamples += numSamples;
		this.#correctConcealedSamples(numSamples, true);
		this.#lifetimeStats.concealmentEvents += isNewConcealmentEvent ? 1 : 0;
	}

	expandedNoiseSamples(numSamples: number, isNewConcealmentEvent: boolean) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedNoiseSamples += numSamples;
		this.#correctConcealedSamples(numSamples, false);
		this.#lifetimeStats.concealmentEvents += isNewConcealmentEvent ? 1 : 0;
	}

	expandedVoiceSamplesCorrection(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedSpeechSamples = addIntToSizeTWithLowerCap(numSamples, this.#expandedSpeechSamples);
		this.#correctConcealedSamples(numSamples, true);
	}

	expandedNoiseSamplesCorrection(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedNoiseSamples = addIntToSizeTWithLowerCap(numSamples, this.#expandedNoiseSamples);
		this.#correctConcealedSamples(numSamples, false);
	}

	decodedOutputPlayed() {
		this.#decodedOutputPlayed = true;
	}

	endExpandEvent(fsHz: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		const eventDurationMs =
			divide(1000 * (this.#lifetimeStats.concealedSamples - this.#concealedSamplesAtEventEnd), fsHz) | 0;
		if (eventDurationMs >= INTERRUPTION_LEN_MS) {
			this.#lifetimeStats.interruptionCount = (this.#lifetimeStats.interruptionCount + 1) | 0;
			this.#lifetimeStats.totalInterruptionDurationMs =
				(this.#lifetimeStats.totalInterruptionDurationMs + eventDurationMs) | 0;
		}
		this.#concealedSamplesAtEventEnd = this.#lifetimeStats.concealedSamples;
	}

	#correctConcealedSamples(numSamples: number, isVoice: boolean) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		if (numSamples < 0) {
			this.#concealedSamplesCorrection -= numSamples;
			if (!isVoice) {
				this.#silentConcealedSamplesCorrection -= numSamples;
			}
			return;
		}
		const canceledOut = Math.min(numSamples, this.#concealedSamplesCorrection);
		this.#concealedSamplesCorrection -= canceledOut;
		this.#lifetimeStats.concealedSamples += numSamples - canceledOut;
		if (!isVoice) {
			const silentCanceledOut = Math.min(numSamples, this.#silentConcealedSamplesCorrection);
			this.#silentConcealedSamplesCorrection -= silentCanceledOut;
			this.#lifetimeStats.silentConcealedSamples += numSamples - silentCanceledOut;
		}
	}

	preemptiveExpandedSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#preemptiveSamples += numSamples;
		this.#operationsAndState.preemptiveSamples += numSamples;
		this.#lifetimeStats.insertedSamplesForDeceleration += numSamples;
	}

	acceleratedSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#accelerateSamples += numSamples;
		this.#operationsAndState.accelerateSamples += numSamples;
		this.#lifetimeStats.removedSamplesForAcceleration += numSamples;
	}

	generatedNoiseSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#lifetimeStats.generatedNoiseSamples += numSamples;
	}

	packetsDiscarded(numPackets: number) {
		this.#lifetimeStats.packetsDiscarded += numPackets;
	}

	secondaryPacketsDiscarded(numPackets: number) {
		this.#discardedSecondaryPackets += numPackets;
		this.#lifetimeStats.fecPacketsDiscarded += numPackets;
	}

	secondaryPacketsReceived(numPackets: number) {
		this.#lifetimeStats.fecPacketsReceived += numPackets;
	}

	increaseCounter(numSamples: number, fsHz: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#timestampsSinceLastReport = (this.#timestampsSinceLastReport + (numSamples >>> 0)) >>> 0;
		if (this.#timestampsSinceLastReport > Math.imul(fsHz, MAX_REPORT_PERIOD) >>> 0) {
			this.#timestampsSinceLastReport = 0;
		}
		this.#lifetimeStats.totalSamplesReceived += numSamples;
	}

	jitterBufferDelay(
		numSamples: number,
		waitingTimeMs: number,
		targetDelayMs: number,
		unlimitedTargetDelayMs: number,
		processingDelayUs: number,
	) {
		const uint64 = (value: number) => BigInt(Math.trunc(value));
		const samples = uint64(numSamples);
		this.#jitterBufferDelayMs = BigInt.asUintN(64, this.#jitterBufferDelayMs + uint64(waitingTimeMs) * samples);
		this.#jitterBufferTargetDelayMs = BigInt.asUintN(
			64,
			this.#jitterBufferTargetDelayMs + uint64(targetDelayMs) * samples,
		);
		this.#jitterBufferMinimumDelayMs = BigInt.asUintN(
			64,
			this.#jitterBufferMinimumDelayMs + uint64(unlimitedTargetDelayMs) * samples,
		);
		this.#lifetimeStats.jitterBufferEmittedCount += numSamples;
		this.#totalProcessingDelayUs = BigInt.asUintN(
			64,
			this.#totalProcessingDelayUs + samples * uint64(processingDelayUs),
		);
	}

	storeWaitingTime(waitingTimeMs: number) {
		if (this.#waitingTimes.length === LEN_WAITING_TIMES) {
			this.#waitingTimes.shift();
		}
		this.#waitingTimes.push(waitingTimeMs);
		this.#operationsAndState.lastWaitingTimeMs = waitingTimeMs;
	}

	secondaryDecodedSamples(numSamples: number) {
		this.#secondaryDecodedSamples = (this.#secondaryDecodedSamples + numSamples) >>> 0;
	}

	flushedPacketBuffer() {
		this.#operationsAndState.packetBufferFlushes++;
	}

	receivedPacket() {
		this.#lifetimeStats.jitterBufferPacketsReceived++;
	}

	relativePacketArrivalDelay(delayMs: number) {
		this.#lifetimeStats.relativePacketArrivalDelayMs += delayMs;
	}

	logDelayedPacketOutageEvent(numSamples: number, _fsHz: number) {
		this.#lifetimeStats.delayedPacketOutageSamples += numSamples;
		this.#lifetimeStats.delayedPacketOutageEvents++;
	}

	getNetworkStatistics(samplesPerPacket: number, stats: NetEqNetworkStatistics) {
		const timestamps = this.#timestampsSinceLastReport;
		stats.accelerateRate = calculateQ14Ratio(this.#accelerateSamples, timestamps);
		stats.preemptiveRate = calculateQ14Ratio(this.#preemptiveSamples, timestamps);
		stats.expandRate = calculateQ14Ratio(this.#expandedSpeechSamples + this.#expandedNoiseSamples, timestamps);
		stats.speechExpandRate = calculateQ14Ratio(this.#expandedSpeechSamples, timestamps);
		stats.secondaryDecodedRate = calculateQ14Ratio(this.#secondaryDecodedSamples, timestamps);
		const discardedSecondarySamples = this.#discardedSecondaryPackets * samplesPerPacket;
		stats.secondaryDiscardedRate = calculateQ14Ratio(
			discardedSecondarySamples,
			(discardedSecondarySamples + this.#secondaryDecodedSamples) >>> 0,
		);

		const waitingTimes = this.#waitingTimes;
		if (waitingTimes.length === 0) {
			stats.meanWaitingTimeMs = -1;
			stats.medianWaitingTimeMs = -1;
			stats.minWaitingTimeMs = -1;
			stats.maxWaitingTimeMs = -1;
		} else {
			waitingTimes.sort((a, b) => a - b);
			const middleLeft = waitingTimes[(waitingTimes.length - 1) >> 1] ?? 0;
			const middleRight = waitingTimes[waitingTimes.length >> 1] ?? 0;
			stats.medianWaitingTimeMs = Math.trunc(((middleLeft + middleRight) | 0) / 2);
			stats.minWaitingTimeMs = waitingTimes[0] ?? 0;
			stats.maxWaitingTimeMs = waitingTimes.at(-1) ?? 0;
			let sum = 0;
			for (const time of waitingTimes) {
				sum += time;
			}
			stats.meanWaitingTimeMs = Math.trunc(sum / waitingTimes.length);
		}

		this.resetMcu();
		this.reset();
	}

	getLifetimeStatistics(): NetEqLifetimeStatistics {
		return {
			...this.#lifetimeStats,
			jitterBufferDelayMs: Number(this.#jitterBufferDelayMs),
			jitterBufferTargetDelayMs: Number(this.#jitterBufferTargetDelayMs),
			jitterBufferMinimumDelayMs: Number(this.#jitterBufferMinimumDelayMs),
			totalProcessingDelayUs: Number(this.#totalProcessingDelayUs),
		};
	}

	getOperationsAndState(): NetEqOperationsAndState {
		return { ...this.#operationsAndState };
	}
}
