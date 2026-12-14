// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2013 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/decision_logic.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { BufferLevelFilter } from "./buffer-level-filter.ts";
import type { Clock } from "./clock.ts";
import { DelayConstraints } from "./delay-constraints.ts";
import { DelayManager, type DelayManagerConfig } from "./delay-manager.ts";
import type {
	Decision,
	Mode,
	NetEqController,
	NetEqControllerConfig,
	NetEqControllerFactory,
	NetEqOperation,
	NetEqStatus,
	PacketArrivedInfo,
	PacketInfo,
} from "./neteq-controller.ts";
import { PacketArrivalHistory } from "./packet-arrival-history.ts";

export type Operation = "normal" | "accelerate" | "fastAccelerate" | "preemptiveExpand";

const POSTPONE_DECODING_LEVEL = 50;
const TARGET_LEVEL_WINDOW_MS = 100;
const DELAY_ADJUSTMENT_GRANULARITY_MS = 20;
const PACKET_HISTORY_SIZE_MS = 2000;
const CNG_TIMEOUT_MS = 1000;
const MIN_TIMESCALE_INTERVAL = 5;
const MS_PER_TICK = 10;
export const SAMPLE_RATES: readonly number[] = [8000, 16000, 32000, 48000];

const INT32_MAX = 2 ** 31 - 1;
const INT32_MIN = -(2 ** 31);

const isTimestretch = (mode: Mode) =>
	mode === "accelerateSuccess" ||
	mode === "accelerateLowEnergy" ||
	mode === "preemptiveExpandSuccess" ||
	mode === "preemptiveExpandLowEnergy";
const isCng = (mode: Mode) => mode === "rfc3389Cng" || mode === "codecInternalCng";
const isExpand = (mode: Mode) => mode === "expand" || mode === "codecPlc";

// IsNewerTimestamp from modules/include/module_common_types_public.h.
function isNewerTimestamp(timestamp: number, previous: number) {
	const value = timestamp >>> 0;
	const prev = previous >>> 0;
	const difference = (value - prev) >>> 0;
	if (difference === 0x80000000) {
		return value > prev;
	}
	return value !== prev && difference < 0x80000000;
}

// PacketBuffer::IsObsoleteTimestamp from modules/audio_coding/neteq/packet_buffer.h.
function isObsoleteTimestamp(timestamp: number, limit: number, horizon: number) {
	return isNewerTimestamp(limit, timestamp) && (horizon === 0 || isNewerTimestamp(timestamp, limit - horizon));
}

// api/neteq/delay_manager_interface.h.
export interface DelayManagerInterface {
	update(arrivalDelayMs: number, reordered: boolean, info: PacketArrivedInfo): void;
	reset(): void;
	readonly targetDelayMs: number;
}

export interface DecisionLogicConfig {
	clock: Clock;
	sampleRate?: number;
	outputSizeSamples?: number;
	allowTimeStretching?: boolean;
	enableRtxHandling?: boolean;
	maxPacketsInBuffer?: number;
	baseMinDelayMs?: number;
	delayManager?: Partial<DelayManagerConfig>;
}

export interface DecisionLogicParts {
	delayManager?: DelayManagerInterface;
	bufferLevelFilter?: BufferLevelFilter;
	packetArrivalHistory?: PacketArrivalHistory;
}

export class DecisionLogic implements NetEqController {
	#clock: Clock;
	#delayManager: DelayManagerInterface;
	#delayConstraints: DelayConstraints;
	#bufferLevelFilter: BufferLevelFilter;
	#packetArrivalHistory: PacketArrivalHistory;
	#sampleRateKhz = 0;
	#noiseFastForward = 0;
	#packetLengthSamples = 0;
	#sampleMemory = 0;
	#prevTimeScale = false;
	#disallowTimeStretching: boolean;
	#timescaleFrom = 0;
	#timescaleMs = 0;
	#timeStretchedCnSamples = 0;
	#bufferFlush = false;

	constructor(config: DecisionLogicConfig, parts: DecisionLogicParts = {}) {
		this.#clock = config.clock;
		this.#delayManager = parts.delayManager ?? new DelayManager(config.clock, config.delayManager);
		this.#delayConstraints = new DelayConstraints(config.maxPacketsInBuffer ?? 200, config.baseMinDelayMs ?? 0);
		this.#bufferLevelFilter = parts.bufferLevelFilter ?? new BufferLevelFilter();
		this.#packetArrivalHistory =
			parts.packetArrivalHistory ?? new PacketArrivalHistory(config.clock, PACKET_HISTORY_SIZE_MS);
		this.#disallowTimeStretching = !(config.allowTimeStretching ?? true);
		this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL + 1);
		const sampleRate = config.sampleRate ?? 48000;
		this.setSampleRate(sampleRate, config.outputSizeSamples ?? sampleRate / 100);
	}

	reset() {}

	softReset() {
		this.#packetLengthSamples = 0;
		this.#sampleMemory = 0;
		this.#prevTimeScale = false;
		this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL + 1);
		this.#timeStretchedCnSamples = 0;
		this.#delayManager.reset();
		this.#bufferLevelFilter.reset();
		this.#packetArrivalHistory.reset();
	}

	setSampleRate(fsHz: number, _outputSizeSamples: number) {
		if (!SAMPLE_RATES.includes(fsHz)) {
			throw new RangeError(`The sample rate must be one of ${SAMPLE_RATES.join(", ")} Hz`);
		}
		this.#sampleRateKhz = fsHz / 1000;
		this.#packetArrivalHistory.sampleRate = fsHz;
	}

	getDecision(status: NetEqStatus): Decision {
		return { operation: this.#decide(status), resetDecoder: false };
	}

	#decide(status: NetEqStatus): NetEqOperation {
		this.#prevTimeScale = this.#prevTimeScale && isTimestretch(status.lastMode);
		if (this.#prevTimeScale) {
			this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL);
		}
		if (!isCng(status.lastMode) && !isExpand(status.lastMode)) {
			this.#filterBufferLevel(status.packetBufferInfo.spanSamples);
		}

		if (status.lastMode === "error") {
			return status.nextPacket ? "undefined" : "expand";
		}

		const next = status.nextPacket;
		if (next?.isCng) {
			return this.#cngOperation(status, next);
		}
		if (!next) {
			return this.#noPacket(status);
		}
		if (this.#postponeDecode(status)) {
			return this.#noPacket(status);
		}

		const fiveSecondsSamples = (5000 * this.#sampleRateKhz) >>> 0;
		if (status.targetTimestamp >>> 0 === next.timestamp >>> 0) {
			return this.#expectedPacketAvailable(status);
		}
		if (!isObsoleteTimestamp(next.timestamp, status.targetTimestamp, fiveSecondsSamples)) {
			return this.#futurePacketAvailable(status, next);
		}
		return "undefined";
	}

	get targetLevelMs() {
		return this.#delayConstraints.clamp(this.unlimitedTargetLevelMs);
	}

	get unlimitedTargetLevelMs() {
		return this.#delayManager.targetDelayMs;
	}

	get filteredBufferLevel() {
		return this.#bufferLevelFilter.filteredCurrentLevel;
	}

	packetArrived(fsHz: number, shouldUpdateStats: boolean, info: PacketArrivedInfo) {
		this.#bufferFlush = this.#bufferFlush || info.bufferFlush;
		if (!shouldUpdateStats || info.isCngOrDtmf) {
			return void 0;
		}
		if (info.packetLengthSamples > 0 && fsHz > 0 && info.packetLengthSamples !== this.#packetLengthSamples) {
			this.#packetLengthSamples = info.packetLengthSamples;
			this.#delayConstraints.setPacketAudioLength(Math.trunc((this.#packetLengthSamples * 1000) / fsHz) | 0);
		}
		const inserted = this.#packetArrivalHistory.insert(info.mainTimestamp, info.packetLengthSamples | 0);
		if (!inserted || this.#packetArrivalHistory.size < 2) {
			return void 0;
		}
		const arrivalDelayMs = this.#packetArrivalHistory.getDelayMs(info.mainTimestamp);
		const reordered = !this.#packetArrivalHistory.isNewestRtpTimestamp(info.mainTimestamp);
		this.#delayManager.update(arrivalDelayMs, reordered, info);
		return arrivalDelayMs;
	}

	registerEmptyPacket() {}

	setMaximumDelay(delayMs: number) {
		return this.#delayConstraints.setMaximumDelay(delayMs);
	}

	setMinimumDelay(delayMs: number) {
		return this.#delayConstraints.setMinimumDelay(delayMs);
	}

	setBaseMinimumDelay(delayMs: number) {
		return this.#delayConstraints.setBaseMinimumDelay(delayMs);
	}

	getBaseMinimumDelay() {
		return this.#delayConstraints.baseMinimumDelay;
	}

	get baseMinimumDelay() {
		return this.#delayConstraints.baseMinimumDelay;
	}

	get peakFound() {
		return false;
	}

	expandDecision(_operation: NetEqOperation) {}

	notifyMutedState() {}

	addSampleMemory(value: number) {
		this.#sampleMemory = (this.#sampleMemory + value) | 0;
	}

	get sampleMemory() {
		return this.#sampleMemory;
	}

	set sampleMemory(value: number) {
		this.#sampleMemory = value | 0;
	}

	get noiseFastForward() {
		return this.#noiseFastForward;
	}

	get packetLengthSamples() {
		return this.#packetLengthSamples;
	}

	set packetLengthSamples(value: number) {
		this.#packetLengthSamples = value;
	}

	get prevTimeScale() {
		return this.#prevTimeScale;
	}

	set prevTimeScale(value: boolean) {
		this.#prevTimeScale = value;
	}

	get maxDelayMs() {
		return this.#packetArrivalHistory.getMaxDelayMs();
	}

	arrived(timestamp: number, lengthSamples: number) {
		return this.packetArrived(this.#sampleRateKhz * 1000, true, {
			packetLengthSamples: lengthSamples,
			mainTimestamp: timestamp,
			mainSequenceNumber: 0,
			isCngOrDtmf: false,
			isDtx: false,
			bufferFlush: false,
		});
	}

	playoutDelayMs(playoutTimestamp: number) {
		return this.#packetArrivalHistory.getDelayMs(playoutTimestamp);
	}

	expectedPacketAvailable(playoutTimestamp: number, lastExpand: boolean): Operation {
		if (this.#disallowTimeStretching || lastExpand) {
			return "normal";
		}
		return this.#timeStretch(this.playoutDelayMs(playoutTimestamp));
	}

	timeStretched() {
		this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL + 1);
	}

	aboveTargetDelay(bufferDelayMs: number) {
		return bufferDelayMs > this.targetLevelMs + TARGET_LEVEL_WINDOW_MS / 2;
	}

	#startTimescaleCountdown(ticks: number) {
		this.#timescaleFrom = this.#clock.now();
		this.#timescaleMs = ticks * MS_PER_TICK;
	}

	#timescaleAllowed() {
		return this.#clock.now() - this.#timescaleFrom >= this.#timescaleMs;
	}

	#filterBufferLevel(bufferSizeSamples: number) {
		this.#bufferLevelFilter.setTargetBufferLevel(this.targetLevelMs);
		let timeStretchedSamples = this.#timeStretchedCnSamples;
		if (this.#prevTimeScale) {
			timeStretchedSamples = (timeStretchedSamples + this.#sampleMemory) | 0;
		}
		if (this.#bufferFlush) {
			this.#bufferLevelFilter.setFilteredBufferLevel(bufferSizeSamples);
			this.#bufferFlush = false;
		} else {
			this.#bufferLevelFilter.update(bufferSizeSamples, timeStretchedSamples);
		}
		this.#prevTimeScale = false;
		this.#timeStretchedCnSamples = 0;
	}

	#cngOperation(status: NetEqStatus, next: PacketInfo): NetEqOperation {
		let timestampDiff = (status.generatedNoiseSamples + status.targetTimestamp - next.timestamp) | 0;
		const optimalLevelSamp = Math.imul(this.targetLevelMs, this.#sampleRateKhz);
		const excessWaitingTimeSamp = -timestampDiff - optimalLevelSamp;
		if (excessWaitingTimeSamp > Math.trunc(optimalLevelSamp / 2)) {
			this.#noiseFastForward += excessWaitingTimeSamp;
			timestampDiff = Math.min(INT32_MAX, Math.max(INT32_MIN, timestampDiff + excessWaitingTimeSamp));
		}
		if (timestampDiff < 0 && status.lastMode === "rfc3389Cng") {
			return "rfc3389CngNoPacket";
		}
		this.#noiseFastForward = 0;
		return "rfc3389Cng";
	}

	#noPacket(status: NetEqStatus): NetEqOperation {
		switch (status.lastMode) {
			case "rfc3389Cng":
				return "rfc3389CngNoPacket";
			case "codecInternalCng":
				if (status.generatedNoiseSamples > CNG_TIMEOUT_MS * this.#sampleRateKhz) {
					return "expand";
				}
				return "codecInternalCng";
			default:
				return status.playDtmf ? "dtmf" : "expand";
		}
	}

	#expectedPacketAvailable(status: NetEqStatus): NetEqOperation {
		if (!this.#disallowTimeStretching && status.lastMode !== "expand" && !status.playDtmf) {
			return this.#timeStretch(this.playoutDelayMs((status.targetTimestamp - status.syncBufferSamples) >>> 0));
		}
		return "normal";
	}

	#timeStretch(playoutDelayMs: number): Operation {
		const lowLimit = this.targetLevelMs;
		const highLimit = lowLimit + this.#packetArrivalHistory.getMaxDelayMs() + DELAY_ADJUSTMENT_GRANULARITY_MS;
		if (playoutDelayMs >= highLimit * 4) {
			return "fastAccelerate";
		}
		if (this.#timescaleAllowed()) {
			if (playoutDelayMs >= highLimit) {
				return "accelerate";
			}
			if (playoutDelayMs < lowLimit) {
				return "preemptiveExpand";
			}
		}
		return "normal";
	}

	#futurePacketAvailable(status: NetEqStatus, next: PacketInfo): NetEqOperation {
		const bufferDelaySamples = status.packetBufferInfo.spanSamplesWaitTime | 0;
		const bufferDelayMs = Math.trunc(bufferDelaySamples / this.#sampleRateKhz);
		if (this.#packetTooEarly(status, next) && !this.aboveTargetDelay(bufferDelayMs)) {
			return this.#noPacket(status);
		}
		const timestampLeap = (next.timestamp - status.targetTimestamp) >>> 0;
		if (timestampLeap !== status.generatedNoiseSamples) {
			this.#bufferLevelFilter.setFilteredBufferLevel(bufferDelaySamples);
		}
		switch (status.lastMode) {
			case "expand":
				return "merge";
			case "codecPlc":
			case "rfc3389Cng":
			case "codecInternalCng":
				return "normal";
			default:
				return status.playDtmf ? "dtmf" : "expand";
		}
	}

	#postponeDecode(status: NetEqStatus) {
		const minBufferLevelSamples = Math.trunc(
			(this.targetLevelMs * this.#sampleRateKhz * POSTPONE_DECODING_LEVEL) / 100,
		);
		if (status.packetBufferInfo.spanSamplesWaitTime >= minBufferLevelSamples) {
			return false;
		}
		if (status.packetBufferInfo.dtxOrCng) {
			return false;
		}
		if (isCng(status.lastMode)) {
			return true;
		}
		return isExpand(status.lastMode) && (status.expandMutefactor << 16) >> 16 < 16384 / 2;
	}

	#packetTooEarly(status: NetEqStatus, next: PacketInfo) {
		return (next.timestamp - status.targetTimestamp) >>> 0 > status.generatedNoiseSamples;
	}
}

export const createDecisionLogic = ((config: NetEqControllerConfig, delayManager?: Partial<DelayManagerConfig>) =>
	new DecisionLogic({
		clock: config.clock,
		allowTimeStretching: config.allowTimeStretching,
		enableRtxHandling: config.enableRtxHandling,
		maxPacketsInBuffer: config.maxPacketsInBuffer,
		baseMinDelayMs: config.baseMinDelayMs,
		...(delayManager ? { delayManager } : {}),
	})) satisfies NetEqControllerFactory;
