// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/neteq_impl.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { Accelerate } from "./accelerate.ts";
import type { AudioDecoder, SpeechType } from "./audio-decoder.ts";
import { AudioMultiVector, MAX_NUMBER_OF_AUDIO_CHANNELS } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import type { Clock } from "./clock.ts";
import { createDecisionLogic } from "./decision-logic.ts";
import { DecoderDatabase, type DecoderSpec } from "./decoder-database.ts";
import type { DelayManagerConfig } from "./delay-manager.ts";
import { Expand } from "./expand.ts";
import { Merge } from "./merge.ts";
import type {
	Mode,
	NetEqController,
	NetEqControllerFactory,
	NetEqOperation,
	NetEqStatus,
	PacketArrivedInfo,
} from "./neteq-controller.ts";
import { Normal } from "./normal.ts";
import { Packet } from "./packet.ts";
import { PacketBuffer, type SmartFlushingConfig } from "./packet-buffer.ts";
import { PreemptiveExpand } from "./preemptive-expand.ts";
import { RandomVector } from "./random-vector.ts";
import {
	type NetEqLifetimeStatistics,
	type NetEqNetworkStatistics,
	type NetEqOperationsAndState,
	StatisticsCalculator,
} from "./statistics-calculator.ts";
import { SyncBuffer } from "./sync-buffer.ts";
import { type Stopwatch, TickTimer } from "./tick-timer.ts";

const OUTPUT_SIZE_MS = 10;
const MAX_FRAME_SIZE = 5760;
const SYNC_BUFFER_SIZE = MAX_FRAME_SIZE + 60 * 48;
const MAX_DATA_SIZE_SAMPLES = 7680;

const OK = 0;
const FAIL = -1;
const OTHER_ERROR = 1;
const INVALID_OPERATION = 5;
const DECODER_NOT_FOUND = 7;
const DECODED_TOO_MUCH = 12;
const SAMPLE_UNDERRUN = 14;
const DECODER_ERROR_CODE = 15;
const OTHER_DECODER_ERROR = 16;
const PACKET_BUFFER_CORRUPTION = 18;
const ACCELERATE_ERROR = 9;
const PREEMPTIVE_EXPAND_ERROR = 10;

export const OUTPUT_SPEECH_TYPES = ["normalSpeech", "plc", "cng", "plcCng", "undefined", "codecPlc"] as const;
export type OutputSpeechType = (typeof OUTPUT_SPEECH_TYPES)[number];

export interface AudioFrame {
	data: Int16Array;
	samplesPerChannel: number;
	numChannels: number;
	sampleRateHz: number;
	speechType: OutputSpeechType;
	muted: boolean;
	timestamp: number;
}

export function createAudioFrame(): AudioFrame {
	return {
		data: new Int16Array(MAX_DATA_SIZE_SAMPLES),
		samplesPerChannel: 0,
		numChannels: 1,
		sampleRateHz: 0,
		speechType: "undefined",
		muted: true,
		timestamp: 0,
	};
}

export interface RtpHeader {
	payloadType: number;
	sequenceNumber: number;
	timestamp: number;
}

export type ExpandFactory = (
	backgroundNoise: BackgroundNoise,
	syncBuffer: SyncBuffer,
	randomVector: RandomVector,
	statistics: StatisticsCalculator,
	fsHz: number,
	numChannels: number,
) => Expand;
export type AccelerateFactory = (fsHz: number, numChannels: number, backgroundNoise: BackgroundNoise) => Accelerate;
export type PreemptiveExpandFactory = (
	fsHz: number,
	numChannels: number,
	backgroundNoise: BackgroundNoise,
	overlapSamples: number,
) => PreemptiveExpand;

export interface NetEqOptions {
	sampleRateHz?: number;
	maxPacketsInBuffer?: number;
	maxDelayMs?: number;
	minDelayMs?: number;
	enableFastAccelerate?: boolean;
	enableMutedState?: boolean;
	enableRtxHandling?: boolean;
	noTimeStretching?: boolean;
	controller?: NetEqControllerFactory;
	delayManager?: Partial<DelayManagerConfig>;
	smartFlushing?: SmartFlushingConfig;
	expand?: ExpandFactory;
	accelerate?: AccelerateFactory;
	preemptiveExpand?: PreemptiveExpandFactory;
	clock?: Clock;
}

type OutputType = "normalSpeech" | "plc" | "cng" | "plcCng" | "codecPlc";

export class NetEq<P = Uint8Array> {
	readonly #tickTimer: TickTimer;
	readonly #decoderDatabase = new DecoderDatabase<P>();
	readonly #packetBuffer: PacketBuffer;
	readonly #expandFactory: ExpandFactory;
	readonly #accelerateFactory: AccelerateFactory;
	readonly #preemptiveExpandFactory: PreemptiveExpandFactory;
	readonly #stats: StatisticsCalculator;
	#backgroundNoise!: BackgroundNoise;
	readonly #controller: NetEqController;
	#algorithmBuffer!: AudioMultiVector;
	#syncBuffer!: SyncBuffer;
	#expand!: Expand;
	#normal!: Normal;
	#merge!: Merge;
	#accelerate!: Accelerate;
	#preemptiveExpand!: PreemptiveExpand;
	readonly #randomVector = new RandomVector();
	#fsHz: number;
	#fsMult: number;
	#lastOutputSampleRateHz: number;
	#outputSizeSamples: number;
	#decoderFrameLength: number;
	#lastMode: Mode = "normal";
	#lastOperation: NetEqOperation = "undefined";
	#lastDecodedType: SpeechType | undefined;
	#decodedBuffer = new Int16Array(MAX_FRAME_SIZE);
	#playoutTimestamp = 0;
	#newCodec = false;
	#timestamp = 0;
	#resetDecoder = false;
	#currentRtpPayloadType: number | undefined;
	#firstPacket = true;
	#enableFastAccelerate: boolean;
	readonly #enableMutedState: boolean;
	#generatedNoiseStopwatch: Stopwatch | undefined;

	constructor(options: NetEqOptions = {}) {
		const maxPacketsInBuffer = options.maxPacketsInBuffer ?? 200;
		const minDelayMs = options.minDelayMs ?? 0;
		this.#tickTimer = new TickTimer();
		this.#stats = new StatisticsCalculator(this.#tickTimer);
		this.#packetBuffer = new PacketBuffer(maxPacketsInBuffer, this.#tickTimer, this.#stats, options.smartFlushing);
		const tickTimer = this.#tickTimer;
		const clock = options.clock ?? { now: () => tickTimer.ticks * tickTimer.msPerTick };
		const controllerFactory = options.controller ?? createDecisionLogic;
		this.#controller = controllerFactory(
			{
				allowTimeStretching: !(options.noTimeStretching ?? false),
				enableRtxHandling: options.enableRtxHandling ?? false,
				maxPacketsInBuffer,
				baseMinDelayMs: minDelayMs,
				clock,
			},
			options.delayManager,
		);
		this.#expandFactory =
			options.expand ??
			((backgroundNoise, syncBuffer, randomVector, statistics, fsHz, numChannels) =>
				new Expand(backgroundNoise, syncBuffer, randomVector, statistics, fsHz, numChannels));
		this.#accelerateFactory =
			options.accelerate ??
			((fsHz, numChannels, backgroundNoise) => new Accelerate(fsHz, numChannels, backgroundNoise));
		this.#preemptiveExpandFactory =
			options.preemptiveExpand ??
			((fsHz, numChannels, backgroundNoise, overlapSamples) =>
				new PreemptiveExpand(fsHz, numChannels, backgroundNoise, overlapSamples));
		this.#enableFastAccelerate = options.enableFastAccelerate ?? false;
		this.#enableMutedState = options.enableMutedState ?? false;

		let fs = options.sampleRateHz ?? 48000;
		if (fs !== 8000 && fs !== 16000 && fs !== 32000 && fs !== 48000) {
			fs = 8000;
		}
		this.#controller.setMaximumDelay(options.maxDelayMs ?? 0);
		this.#fsHz = fs;
		this.#fsMult = fs / 8000;
		this.#lastOutputSampleRateHz = fs;
		this.#outputSizeSamples = OUTPUT_SIZE_MS * 8 * this.#fsMult;
		this.#controller.setSampleRate(this.#fsHz, this.#outputSizeSamples);
		this.#decoderFrameLength = 2 * this.#outputSizeSamples;
		this.#setSampleRateAndChannels(fs, 1);
	}

	registerPayloadType(payloadType: number, spec: DecoderSpec<P>) {
		return this.#decoderDatabase.registerPayload(payloadType, spec);
	}

	removePayloadType(payloadType: number) {
		this.#decoderDatabase.remove(payloadType);
		this.#packetBuffer.discardPacketsWithPayloadType(payloadType);
		return OK;
	}

	removeAllPayloadTypes() {
		this.#decoderDatabase.removeAll();
	}

	insertPacket(header: RtpHeader, payload: P): number {
		this.#stats.receivedPacket();
		const payloadType = header.payloadType;
		const sequenceNumber = header.sequenceNumber & 0xffff;
		const rtpTimestamp = header.timestamp >>> 0;

		let updateSampleRateAndChannels = this.#firstPacket;
		const mainTimestamp = rtpTimestamp;
		if (updateSampleRateAndChannels) {
			this.#packetBuffer.flush();
			this.#syncBuffer.increaseEndTimestamp((mainTimestamp - this.#timestamp) >>> 0);
			this.#timestamp = mainTimestamp;
		}

		const info = this.#decoderDatabase.getDecoderInfo(payloadType);
		if (!info) {
			return FAIL;
		}
		const parsedPacketList: Packet[] = [];
		for (const result of info.decoder.parsePayload(payload, rtpTimestamp)) {
			const packet = new Packet();
			packet.sequenceNumber = sequenceNumber;
			packet.payloadType = payloadType;
			packet.timestamp = result.timestamp >>> 0;
			packet.priority = { codecLevel: result.priority, redLevel: 0 };
			packet.frame = result.frame;
			parsedPacketList.push(packet);
		}

		const numberOfPrimaryPackets = parsedPacketList.filter((packet) => packet.priority.codecLevel === 0).length;
		if (numberOfPrimaryPackets < parsedPacketList.length) {
			this.#stats.secondaryPacketsReceived(parsedPacketList.length - numberOfPrimaryPackets);
		}

		const targetLevelMs = this.#controller.targetLevelMs;
		for (const packet of parsedPacketList) {
			const arrived = this.#toPacketArrivedInfo(packet);
			if (this.#maybeChangePayloadType(packet.payloadType)) {
				this.#packetBuffer.flush();
				this.#newCodec = true;
				updateSampleRateAndChannels = true;
				arrived.bufferFlush = true;
			}
			const returnValue = this.#packetBuffer.insertPacket(
				packet,
				this.#decoderFrameLength,
				this.#lastOutputSampleRateHz,
				targetLevelMs,
			);
			if (returnValue === PacketBuffer.FLUSHED) {
				this.#newCodec = true;
				updateSampleRateAndChannels = true;
				arrived.bufferFlush = true;
			} else if (returnValue === PacketBuffer.PARTIAL_FLUSH) {
				const nextPacket = this.#packetBuffer.peekNextPacket();
				if (nextPacket) {
					this.#timestamp = nextPacket.timestamp;
					this.#syncBuffer.increaseEndTimestamp((this.#timestamp - this.#syncBuffer.endTimestamp) >>> 0);
				}
				arrived.bufferFlush = true;
			} else if (returnValue !== PacketBuffer.OK) {
				return FAIL;
			}
			const shouldUpdateStats = !this.#newCodec;
			const relativeDelay = this.#controller.packetArrived(this.#fsHz, shouldUpdateStats, arrived);
			if (relativeDelay !== void 0) {
				this.#stats.relativePacketArrivalDelay(relativeDelay);
			}
		}

		if (this.#firstPacket) {
			this.#firstPacket = false;
			this.#newCodec = true;
		}

		if (updateSampleRateAndChannels && !this.#packetBuffer.empty) {
			const nextPacket = this.#packetBuffer.peekNextPacket() as Packet;
			const decoderInfo = this.#decoderDatabase.getDecoderInfo(nextPacket.payloadType);
			if (decoderInfo) {
				const channels = decoderInfo.decoder.channels;
				if (decoderInfo.sampleRateHz !== this.#fsHz || channels !== this.#algorithmBuffer.channels) {
					this.#setSampleRateAndChannels(decoderInfo.sampleRateHz, channels);
				}
			}
		}
		return OK;
	}

	getAudio(frame: AudioFrame, actionOverride?: NetEqOperation): number {
		if (this.#getAudioInternal(frame, actionOverride) !== 0) {
			return FAIL;
		}
		this.#stats.increaseCounter(this.#outputSizeSamples, this.#fsHz);
		frame.speechType = this.#lastOutputType();
		this.#lastOutputSampleRateHz = frame.sampleRateHz;
		return OK;
	}

	setMinimumDelay(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setMinimumDelay(delayMs);
	}

	setMaximumDelay(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setMaximumDelay(delayMs);
	}

	setBaseMinimumDelayMs(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setBaseMinimumDelay(delayMs);
	}

	get baseMinimumDelayMs() {
		return this.#controller.getBaseMinimumDelay();
	}

	get targetDelayMs() {
		return this.#controller.targetLevelMs;
	}

	get filteredCurrentDelayMs() {
		const delaySamples = this.#controller.filteredBufferLevel + this.#syncBuffer.futureLength;
		return Math.trunc(delaySamples / (this.#fsHz / 1000));
	}

	networkStatistics(): NetEqNetworkStatistics {
		const stats = this.currentNetworkStatistics();
		this.#stats.getNetworkStatistics(this.#decoderFrameLength, stats);
		return stats;
	}

	currentNetworkStatistics(): NetEqNetworkStatistics {
		const stats = StatisticsCalculator.emptyNetworkStatistics();
		const totalSamplesInBuffers =
			this.#packetBuffer.numSamplesInBuffer(this.#decoderFrameLength) + this.#syncBuffer.futureLength;
		stats.preferredBufferSizeMs = this.#controller.targetLevelMs;
		stats.jitterPeaksFound = Number(this.#controller.peakFound);
		stats.currentBufferSizeMs = Math.trunc((totalSamplesInBuffers * 1000) / this.#fsHz) & 0xffff;
		return stats;
	}

	get lifetimeStatistics(): NetEqLifetimeStatistics {
		return this.#stats.getLifetimeStatistics();
	}

	get operationsAndState(): NetEqOperationsAndState {
		const result = this.#stats.getOperationsAndState();
		result.currentBufferSizeMs = Math.trunc(
			((this.#packetBuffer.numSamplesInBuffer(this.#decoderFrameLength) + this.#syncBuffer.futureLength) * 1000) /
				this.#fsHz,
		);
		result.currentFrameSizeMs = Math.trunc((this.#decoderFrameLength * 1000) / this.#fsHz);
		const next = this.#packetBuffer.peekNextPacket();
		result.nextPacketAvailable = next !== void 0 && next.timestamp === this.#syncBuffer.endTimestamp;
		return result;
	}

	get playoutTimestamp(): number | undefined {
		if (this.#firstPacket || this.#lastMode === "rfc3389Cng" || this.#lastMode === "codecInternalCng") {
			return void 0;
		}
		return this.#playoutTimestamp;
	}

	get lastOutputSampleRateHz() {
		return this.#lastOutputSampleRateHz;
	}

	flushBuffers() {
		this.#packetBuffer.flush();
		this.#syncBuffer.flush();
		this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - this.#expand.overlapLength;
		this.#firstPacket = true;
	}

	get syncBufferSizeMs() {
		return Math.trunc(this.#syncBuffer.futureLength / (this.#fsHz / 1000));
	}

	get lastOperation(): NetEqOperation {
		return this.#lastOperation;
	}

	setMaximumBufferPackets(maxPackets: number) {
		this.#packetBuffer.setMaxNumberOfPackets(maxPackets);
	}

	setFastAccelerate(enable: boolean) {
		this.#enableFastAccelerate = enable;
	}

	#maybeChangePayloadType(payloadType: number) {
		let changed = false;
		if (this.#currentRtpPayloadType !== void 0 && this.#currentRtpPayloadType !== payloadType) {
			changed = true;
		}
		this.#currentRtpPayloadType = payloadType;
		return changed;
	}

	#getAudioInternal(frame: AudioFrame, actionOverride: NetEqOperation | undefined): number {
		const packetList: Packet[] = [];
		this.#tickTimer.increment();

		if (this.#enableMutedState && this.#expand.muted && this.#packetBuffer.empty) {
			this.#playoutTimestamp = (this.#playoutTimestamp + this.#outputSizeSamples) >>> 0;
			frame.sampleRateHz = this.#fsHz;
			frame.samplesPerChannel = this.#outputSizeSamples;
			frame.numChannels = this.#syncBuffer.channels;
			frame.speechType = "undefined";
			frame.muted = true;
			frame.data.fill(0, 0, this.#outputSizeSamples * frame.numChannels);
			frame.timestamp = this.#firstPacket ? 0 : (this.#playoutTimestamp - frame.samplesPerChannel) >>> 0;
			this.#stats.expandedNoiseSamples(this.#outputSizeSamples, false);
			this.#controller.notifyMutedState();
			return 0;
		}
		const decision = this.#getDecision(packetList, actionOverride);
		if (decision.returnValue !== 0) {
			this.#lastMode = "error";
			return decision.returnValue;
		}
		let returnValue = 0;
		let operation = decision.operation;

		const startNumPackets = packetList.length;
		const decoded = this.#decode(packetList, operation);
		operation = decoded.operation;
		const length = decoded.length;
		const speechType = decoded.speechType;
		if (length > 0) {
			this.#lastDecodedType = speechType;
		}

		const codecInternalSidFrame = speechType === "comfortNoise" && startNumPackets > packetList.length;
		if (codecInternalSidFrame) {
			this.#generatedNoiseStopwatch = this.#tickTimer.getNewStopwatch();
		}

		this.#algorithmBuffer.clear();
		switch (operation) {
			case "normal": {
				this.#doNormal(this.#decodedBuffer, length, speechType);
				if (length > 0) {
					this.#stats.decodedOutputPlayed();
				}
				break;
			}
			case "merge": {
				this.#doMerge(this.#decodedBuffer, length, speechType);
				break;
			}
			case "expand": {
				if (this.#currentRtpPayloadType === void 0 || !this.#doCodecPlc()) {
					returnValue = this.#doExpand();
				}
				break;
			}
			case "accelerate":
			case "fastAccelerate": {
				const fastAccelerate = this.#enableFastAccelerate && operation === "fastAccelerate";
				returnValue = this.#doAccelerate(this.#decodedBuffer, length, speechType, fastAccelerate);
				break;
			}
			case "preemptiveExpand": {
				returnValue = this.#doPreemptiveExpand(this.#decodedBuffer, length, speechType);
				break;
			}
			case "codecInternalCng": {
				this.#doCodecInternalCng(this.#decodedBuffer, length);
				break;
			}
			case "rfc3389Cng":
			case "rfc3389CngNoPacket":
			case "dtmf":
				throw new Error(`NetEq operation ${operation} is not supported`);
			case "undefined": {
				this.#lastMode = "error";
				return INVALID_OPERATION;
			}
		}
		this.#lastOperation = operation;
		if (returnValue < 0) {
			return returnValue;
		}

		this.#syncBuffer.pushBack(this.#algorithmBuffer);

		frame.speechType = "undefined";
		frame.timestamp = 0;
		frame.muted = false;
		frame.sampleRateHz = this.#fsHz;
		frame.samplesPerChannel = this.#outputSizeSamples;
		frame.numChannels = this.#syncBuffer.channels;
		const gotAudio = this.#syncBuffer.getNextAudioInterleaved(this.#outputSizeSamples, frame.data);

		if (this.#syncBuffer.futureLength < this.#expand.overlapLength) {
			const missingLookaheadSamples = this.#expand.overlapLength - this.#syncBuffer.futureLength;
			this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - missingLookaheadSamples;
		}

		if (!gotAudio) {
			frame.muted = true;
			frame.data.fill(0, 0, this.#outputSizeSamples * frame.numChannels);
			return SAMPLE_UNDERRUN;
		}

		const lastMode = this.#lastMode;
		if (
			lastMode === "normal" ||
			lastMode === "accelerateFail" ||
			lastMode === "preemptiveExpandFail" ||
			lastMode === "rfc3389Cng" ||
			lastMode === "codecInternalCng"
		) {
			this.#backgroundNoise.update(this.#syncBuffer);
		}

		if (lastMode !== "expand" && lastMode !== "codecPlc") {
			const tempTimestamp = (this.#syncBuffer.endTimestamp - this.#syncBuffer.futureLength) >>> 0;
			if (((tempTimestamp - this.#playoutTimestamp) | 0) > 0) {
				this.#playoutTimestamp = tempTimestamp;
			}
		} else {
			this.#playoutTimestamp = (this.#playoutTimestamp + this.#outputSizeSamples) >>> 0;
		}
		frame.timestamp = this.#firstPacket ? 0 : (this.#playoutTimestamp - frame.samplesPerChannel) >>> 0;

		if (
			!(
				lastMode === "rfc3389Cng" ||
				lastMode === "codecInternalCng" ||
				lastMode === "expand" ||
				lastMode === "codecPlc"
			)
		) {
			this.#generatedNoiseStopwatch = void 0;
		}

		if (decoded.returnValue) {
			return decoded.returnValue;
		}
		return returnValue;
	}

	#getDecision(
		packetList: Packet[],
		actionOverride: NetEqOperation | undefined,
	): { operation: NetEqOperation; returnValue: number } {
		let operation: NetEqOperation = "undefined";
		let endTimestamp = this.#syncBuffer.endTimestamp;
		if (!this.#newCodec) {
			const fiveSecondsSamples = 5 * this.#fsHz;
			this.#packetBuffer.discardOldPackets(endTimestamp, fiveSecondsSamples);
		}
		const packet = this.#packetBuffer.peekNextPacket();

		const samplesLeft = this.#syncBuffer.futureLength - this.#expand.overlapLength;
		if (
			this.#lastMode === "accelerateSuccess" ||
			this.#lastMode === "accelerateLowEnergy" ||
			this.#lastMode === "preemptiveExpandSuccess" ||
			this.#lastMode === "preemptiveExpandLowEnergy"
		) {
			this.#controller.addSampleMemory(-(samplesLeft + this.#outputSizeSamples));
		}

		const generatedNoiseSamples = this.#generatedNoiseStopwatch
			? this.#generatedNoiseStopwatch.elapsedTicks * this.#outputSizeSamples + this.#controller.noiseFastForward
			: 0;
		const status: NetEqStatus = {
			packetBufferInfo: {
				dtxOrCng: this.#packetBuffer.containsDtxOrCngPacket(this.#decoderDatabase),
				numSamples: this.#packetBuffer.numSamplesInBuffer(this.#decoderFrameLength),
				spanSamples: this.#packetBuffer.getSpanSamples(this.#decoderFrameLength, this.#lastOutputSampleRateHz, false),
				spanSamplesWaitTime: this.#packetBuffer.getSpanSamples(
					this.#decoderFrameLength,
					this.#lastOutputSampleRateHz,
					true,
				),
				numPackets: this.#packetBuffer.numPacketsInBuffer,
			},
			targetTimestamp: this.#syncBuffer.endTimestamp,
			expandMutefactor: this.#expand.muteFactor(0),
			lastPacketSamples: this.#decoderFrameLength,
			lastMode: this.#lastMode,
			playDtmf: false,
			generatedNoiseSamples,
			syncBufferSamples: this.#syncBuffer.futureLength,
			nextPacket: packet
				? {
						timestamp: packet.timestamp,
						isDtx: packet.frame?.isDtxPacket ?? false,
						isCng: this.#decoderDatabase.isComfortNoise(packet.payloadType),
					}
				: void 0,
		};
		const decision = this.#controller.getDecision(status);
		operation = decision.operation;
		this.#resetDecoder ||= decision.resetDecoder;

		if (
			packet?.frame?.isDtxPacket &&
			(operation === "merge" ||
				operation === "accelerate" ||
				operation === "fastAccelerate" ||
				operation === "preemptiveExpand")
		) {
			operation = "normal";
		}

		if (actionOverride !== void 0) {
			operation = actionOverride;
		}
		if (
			samplesLeft >= this.#outputSizeSamples &&
			operation !== "merge" &&
			operation !== "accelerate" &&
			operation !== "fastAccelerate" &&
			operation !== "preemptiveExpand"
		) {
			return { operation: "normal", returnValue: 0 };
		}

		this.#controller.expandDecision(operation);
		if (this.#lastMode === "codecPlc" && operation !== "expand") {
			this.#stats.endExpandEvent(this.#fsHz);
		}

		if (this.#newCodec || operation === "undefined") {
			if (!packet) {
				return { operation, returnValue: -1 };
			}
			this.#timestamp = packet.timestamp;
			if (operation !== "rfc3389Cng") {
				operation = "normal";
			}
			this.#syncBuffer.increaseEndTimestamp((this.#timestamp - endTimestamp) >>> 0);
			endTimestamp = this.#timestamp;
			this.#newCodec = false;
			this.#controller.softReset();
			this.#stats.resetMcu();
		}

		let requiredSamples = this.#outputSizeSamples;
		const samples10Ms = 80 * this.#fsMult;
		const samples20Ms = 2 * samples10Ms;
		const samples30Ms = 3 * samples10Ms;

		switch (operation) {
			case "expand": {
				this.#timestamp = endTimestamp;
				return { operation, returnValue: 0 };
			}
			case "rfc3389CngNoPacket":
			case "codecInternalCng": {
				return { operation, returnValue: 0 };
			}
			case "dtmf": {
				throw new Error("NetEq operation dtmf is not supported");
			}
			case "accelerate":
			case "fastAccelerate": {
				if (samplesLeft >= samples30Ms) {
					this.#controller.sampleMemory = samplesLeft;
					this.#controller.prevTimeScale = true;
					return { operation, returnValue: 0 };
				}
				if (samplesLeft >= samples10Ms && this.#decoderFrameLength >= samples30Ms) {
					return { operation: "normal", returnValue: 0 };
				}
				if (samplesLeft < samples20Ms && this.#decoderFrameLength < samples30Ms) {
					requiredSamples = 2 * this.#outputSizeSamples;
					operation = "normal";
				}
				break;
			}
			case "preemptiveExpand": {
				if (samplesLeft >= samples30Ms || (samplesLeft >= samples10Ms && this.#decoderFrameLength >= samples30Ms)) {
					this.#controller.sampleMemory = samplesLeft;
					this.#controller.prevTimeScale = true;
					return { operation, returnValue: 0 };
				}
				if (samplesLeft < samples20Ms && this.#decoderFrameLength < samples30Ms) {
					requiredSamples = 2 * this.#outputSizeSamples;
				}
				break;
			}
			case "merge": {
				requiredSamples = Math.max(this.#merge.requiredFutureSamples(), requiredSamples);
				break;
			}
			default:
				break;
		}

		let extractedSamples = 0;
		if (packet) {
			this.#syncBuffer.increaseEndTimestamp((packet.timestamp - endTimestamp) >>> 0);
			extractedSamples = this.#extractPackets(requiredSamples, packetList);
			if (extractedSamples < 0) {
				return { operation, returnValue: PACKET_BUFFER_CORRUPTION };
			}
		}

		if (operation === "accelerate" || operation === "fastAccelerate" || operation === "preemptiveExpand") {
			this.#controller.sampleMemory = samplesLeft + extractedSamples;
			this.#controller.prevTimeScale = true;
		}

		if (operation === "accelerate" || operation === "fastAccelerate") {
			if (extractedSamples + samplesLeft < samples30Ms) {
				operation = "normal";
			}
		}

		this.#timestamp = this.#syncBuffer.endTimestamp;
		return { operation, returnValue: 0 };
	}

	#decode(
		packetList: Packet[],
		operation: NetEqOperation,
	): { operation: NetEqOperation; length: number; speechType: SpeechType; returnValue: number } {
		let speechType: SpeechType = "speech";
		let decoder: AudioDecoder<P> | undefined = this.#decoderDatabase.activeDecoder;

		const first = packetList[0];
		if (first) {
			const payloadType = first.payloadType;
			if (!this.#decoderDatabase.isComfortNoise(payloadType)) {
				decoder = this.#decoderDatabase.getDecoder(payloadType);
				if (!decoder) {
					packetList.length = 0;
					return { operation, length: 0, speechType, returnValue: DECODER_NOT_FOUND };
				}
				const decoderChanged = this.#decoderDatabase.setActiveDecoder(payloadType);
				if (decoderChanged) {
					const decoderInfo = this.#decoderDatabase.getDecoderInfo(payloadType);
					if (!decoderInfo) {
						packetList.length = 0;
						return { operation, length: 0, speechType, returnValue: DECODER_NOT_FOUND };
					}
					decoder = decoderInfo.decoder;
					if (decoderInfo.sampleRateHz !== this.#fsHz || decoder.channels !== this.#algorithmBuffer.channels) {
						this.#setSampleRateAndChannels(decoderInfo.sampleRateHz, decoder.channels);
					}
					this.#syncBuffer.endTimestamp = this.#timestamp;
					this.#playoutTimestamp = this.#timestamp;
				}
			}
		}

		if (this.#resetDecoder) {
			decoder?.reset();
			this.#resetDecoder = false;
		}

		let decodedLength = 0;
		if (operation === "merge" && decoder?.hasDecodePlc && decoder.decodePlc) {
			decoder.decodePlc(1, this.#decodedBuffer);
		}

		let returnValue: number;
		if (operation === "codecInternalCng") {
			const cng = this.#decodeCng(decoder);
			decodedLength = cng.length;
			speechType = cng.speechType;
			returnValue = cng.returnValue;
		} else {
			const loop = this.#decodeLoop(packetList, decoder);
			decodedLength = loop.length;
			if (loop.speechType) {
				speechType = loop.speechType;
			}
			returnValue = loop.returnValue;
		}

		if (decodedLength < 0) {
			decodedLength = 0;
			this.#syncBuffer.increaseEndTimestamp(this.#decoderFrameLength);
			const errorCode = decoder?.errorCode?.() ?? 0;
			returnValue = errorCode !== 0 ? DECODER_ERROR_CODE : OTHER_DECODER_ERROR;
			operation = "expand";
		}
		if (speechType !== "comfortNoise") {
			this.#syncBuffer.increaseEndTimestamp(Math.trunc(decodedLength / this.#syncBuffer.channels));
		}
		return { operation, length: decodedLength, speechType, returnValue };
	}

	#decodeCng(decoder: AudioDecoder<P> | undefined): { length: number; speechType: SpeechType; returnValue: number } {
		let speechType: SpeechType = "speech";
		if (!decoder) {
			return { length: -1, speechType, returnValue: 0 };
		}
		let decodedLength = 0;
		while (decodedLength < this.#outputSizeSamples) {
			const result = decoder.decodeWithoutPacket?.(this.#decodedBuffer.subarray(decodedLength));
			if (result && result.numDecodedSamples > 0) {
				speechType = result.speechType;
				decodedLength += result.numDecodedSamples;
			} else {
				if (result) {
					speechType = result.speechType;
				}
				decodedLength = -1;
				break;
			}
			if (decodedLength > this.#decodedBuffer.length) {
				return { length: decodedLength, speechType, returnValue: DECODED_TOO_MUCH };
			}
		}
		this.#stats.generatedNoiseSamples(decodedLength);
		return { length: decodedLength, speechType, returnValue: 0 };
	}

	#decodeLoop(
		packetList: Packet[],
		decoder: AudioDecoder<P> | undefined,
	): { length: number; speechType: SpeechType | undefined; returnValue: number } {
		let decodedLength = 0;
		let speechType: SpeechType | undefined;
		while (packetList.length > 0 && !this.#decoderDatabase.isComfortNoise((packetList[0] as Packet).payloadType)) {
			const packet = packetList.shift() as Packet;
			const result = packet.frame?.decode(this.#decodedBuffer.subarray(decodedLength));
			if (result) {
				speechType = result.speechType;
				if (result.numDecodedSamples > 0) {
					decodedLength += result.numDecodedSamples;
					this.#decoderFrameLength = Math.trunc(result.numDecodedSamples / (decoder?.channels ?? 1));
				}
			} else {
				decodedLength = -1;
				packetList.length = 0;
				break;
			}
			if (decodedLength > this.#decodedBuffer.length) {
				packetList.length = 0;
				return { length: decodedLength, speechType, returnValue: DECODED_TOO_MUCH };
			}
		}
		return { length: decodedLength, speechType, returnValue: 0 };
	}

	#doNormal(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		this.#normal.process(decodedBuffer, decodedLength, this.#lastMode, this.#algorithmBuffer);
		if (decodedLength !== 0) {
			this.#lastMode = "normal";
		}
		if (speechType === "comfortNoise" || (this.#lastMode === "codecInternalCng" && decodedLength === 0)) {
			this.#lastMode = "codecInternalCng";
		}
	}

	#doMerge(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		const newLength = this.#merge.process(decodedBuffer, decodedLength, this.#algorithmBuffer);
		const expandLengthCorrection = newLength - Math.trunc(decodedLength / this.#algorithmBuffer.channels);
		if (this.#expand.muted || this.#lastDecodedType === "comfortNoise") {
			this.#stats.expandedNoiseSamplesCorrection(expandLengthCorrection);
		} else {
			this.#stats.expandedVoiceSamplesCorrection(expandLengthCorrection);
		}
		this.#lastMode = "merge";
		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
	}

	#doCodecPlc() {
		const decoder = this.#decoderDatabase.activeDecoder;
		if (!decoder?.generatePlc) {
			return false;
		}
		const channels = this.#algorithmBuffer.channels;
		const requestedSamplesPerChannel = Math.max(
			0,
			this.#outputSizeSamples - (this.#syncBuffer.futureLength - this.#expand.overlapLength),
		);
		const concealment = decoder.generatePlc(requestedSamplesPerChannel);
		if (!concealment || concealment.length === 0) {
			return false;
		}
		if (concealment.length < requestedSamplesPerChannel * channels) {
			throw new RangeError("Codec concealment returned less audio than was asked for");
		}
		this.#syncBuffer.pushBackInterleaved(concealment);
		const concealedSamplesPerChannel = Math.trunc(concealment.length / channels);
		const isNewConcealmentEvent = this.#lastMode !== "codecPlc";
		if (concealment.every((sample) => sample === 0)) {
			this.#stats.expandedNoiseSamples(concealedSamplesPerChannel, isNewConcealmentEvent);
		} else {
			this.#stats.expandedVoiceSamples(concealedSamplesPerChannel, isNewConcealmentEvent);
		}
		this.#lastMode = "codecPlc";
		this.#generatedNoiseStopwatch ??= this.#tickTimer.getNewStopwatch();
		return true;
	}

	#doExpand() {
		while (this.#syncBuffer.futureLength - this.#expand.overlapLength < this.#outputSizeSamples) {
			this.#algorithmBuffer.clear();
			const returnValue = this.#expand.process(this.#algorithmBuffer);
			const length = this.#algorithmBuffer.size;
			const isNewConcealmentEvent = this.#lastMode !== "expand";
			if (this.#expand.muted || this.#lastDecodedType === "comfortNoise") {
				this.#stats.expandedNoiseSamples(length, isNewConcealmentEvent);
			} else {
				this.#stats.expandedVoiceSamples(length, isNewConcealmentEvent);
			}
			this.#lastMode = "expand";
			if (returnValue < 0) {
				return returnValue;
			}
			this.#syncBuffer.pushBack(this.#algorithmBuffer);
			this.#algorithmBuffer.clear();
		}
		this.#generatedNoiseStopwatch ??= this.#tickTimer.getNewStopwatch();
		return 0;
	}

	#borrow(decodedBuffer: Int16Array, decodedLength: number, borrowedSamplesPerChannel: number) {
		const numChannels = this.#algorithmBuffer.channels;
		decodedBuffer.copyWithin(borrowedSamplesPerChannel * numChannels, 0, decodedLength);
		this.#syncBuffer.readInterleavedFromEnd(borrowedSamplesPerChannel, decodedBuffer);
	}

	#doAccelerate(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType, fastAccelerate: boolean) {
		const requiredSamples = 240 * this.#fsMult;
		let borrowedSamplesPerChannel = 0;
		const numChannels = this.#algorithmBuffer.channels;
		const decodedLengthPerChannel = Math.trunc(decodedLength / numChannels);
		let length = decodedLength;
		if (decodedLengthPerChannel < requiredSamples) {
			borrowedSamplesPerChannel = requiredSamples - decodedLengthPerChannel;
			this.#borrow(decodedBuffer, decodedLength, borrowedSamplesPerChannel);
			length = requiredSamples * numChannels;
		}

		const result = this.#accelerate.process(decodedBuffer, length, fastAccelerate, this.#algorithmBuffer);
		this.#stats.acceleratedSamples(result.lengthChange);
		switch (result.returnCode) {
			case "success":
				this.#lastMode = "accelerateSuccess";
				break;
			case "successLowEnergy":
				this.#lastMode = "accelerateLowEnergy";
				break;
			case "noStretch":
				this.#lastMode = "accelerateFail";
				break;
			case "error":
				this.#lastMode = "accelerateFail";
				return ACCELERATE_ERROR;
		}

		if (borrowedSamplesPerChannel > 0) {
			const algorithmLength = this.#algorithmBuffer.size;
			if (algorithmLength < borrowedSamplesPerChannel) {
				this.#syncBuffer.replaceAtIndex(this.#algorithmBuffer, this.#syncBuffer.size - borrowedSamplesPerChannel);
				this.#syncBuffer.pushFrontZeros(borrowedSamplesPerChannel - algorithmLength);
				this.#algorithmBuffer.popFront(algorithmLength);
			} else {
				this.#syncBuffer.replaceAtIndex(
					this.#algorithmBuffer,
					borrowedSamplesPerChannel,
					this.#syncBuffer.size - borrowedSamplesPerChannel,
				);
				this.#algorithmBuffer.popFront(borrowedSamplesPerChannel);
			}
		}

		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
		return 0;
	}

	#doPreemptiveExpand(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		const requiredSamples = 240 * this.#fsMult;
		const numChannels = this.#algorithmBuffer.channels;
		let borrowedSamplesPerChannel = 0;
		let oldBorrowedSamplesPerChannel = 0;
		const decodedLengthPerChannel = Math.trunc(decodedLength / numChannels);
		let length = decodedLength;
		if (decodedLengthPerChannel < requiredSamples) {
			borrowedSamplesPerChannel = requiredSamples - decodedLengthPerChannel;
			oldBorrowedSamplesPerChannel =
				borrowedSamplesPerChannel > this.#syncBuffer.futureLength
					? borrowedSamplesPerChannel - this.#syncBuffer.futureLength
					: 0;
			this.#borrow(decodedBuffer, decodedLength, borrowedSamplesPerChannel);
			length = requiredSamples * numChannels;
		}

		const result = this.#preemptiveExpand.process(
			decodedBuffer,
			length,
			oldBorrowedSamplesPerChannel,
			this.#algorithmBuffer,
		);
		this.#stats.preemptiveExpandedSamples(result.lengthChange);
		switch (result.returnCode) {
			case "success":
				this.#lastMode = "preemptiveExpandSuccess";
				break;
			case "successLowEnergy":
				this.#lastMode = "preemptiveExpandLowEnergy";
				break;
			case "noStretch":
				this.#lastMode = "preemptiveExpandFail";
				break;
			case "error":
				this.#lastMode = "preemptiveExpandFail";
				return PREEMPTIVE_EXPAND_ERROR;
		}

		if (borrowedSamplesPerChannel > 0) {
			this.#syncBuffer.replaceAtIndex(
				this.#algorithmBuffer,
				borrowedSamplesPerChannel,
				this.#syncBuffer.size - borrowedSamplesPerChannel,
			);
			this.#algorithmBuffer.popFront(borrowedSamplesPerChannel);
		}

		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
		return 0;
	}

	#doCodecInternalCng(decodedBuffer: Int16Array, decodedLength: number) {
		this.#normal.process(decodedBuffer, decodedLength, this.#lastMode, this.#algorithmBuffer);
		this.#lastMode = "codecInternalCng";
		this.#expand.reset();
	}

	#extractPackets(requiredSamples: number, packetList: Packet[]) {
		let nextPacket = this.#packetBuffer.peekNextPacket();
		if (!nextPacket) {
			return -1;
		}
		const firstTimestamp = nextPacket.timestamp;
		let extractedSamples = 0;
		let nextPacketAvailable = false;

		do {
			this.#timestamp = nextPacket.timestamp;
			const packet = this.#packetBuffer.getNextPacket();
			nextPacket = void 0;
			if (!packet) {
				return -1;
			}
			const waitingTimeMs = packet.waitingTime?.elapsedMs ?? 0;
			this.#stats.storeWaitingTime(waitingTimeMs);

			const hasCngPacket = this.#decoderDatabase.isComfortNoise(packet.payloadType);
			let packetDuration = 0;
			if (packet.frame) {
				packetDuration = packet.frame.duration;
				if (packet.priority.codecLevel > 0) {
					this.#stats.secondaryDecodedSamples(packetDuration);
				}
			}
			if (packetDuration === 0) {
				packetDuration = this.#decoderFrameLength;
			}
			extractedSamples = ((packet.timestamp - firstTimestamp) >>> 0) + packetDuration;

			this.#stats.jitterBufferDelay(
				packetDuration,
				waitingTimeMs,
				this.#controller.targetLevelMs,
				this.#controller.unlimitedTargetLevelMs,
				0,
			);

			nextPacket = this.#packetBuffer.peekNextPacket();
			nextPacketAvailable =
				nextPacket !== void 0 &&
				nextPacket.payloadType === packet.payloadType &&
				nextPacket.timestamp === packet.timestamp + packetDuration &&
				!hasCngPacket;

			packetList.push(packet);
		} while (extractedSamples < requiredSamples && nextPacketAvailable && nextPacket);

		if (extractedSamples > 0) {
			this.#packetBuffer.discardAllOldPackets(this.#timestamp);
		}
		return extractedSamples;
	}

	#updatePlcComponents(fsHz: number, channels: number) {
		this.#expand = this.#expandFactory(
			this.#backgroundNoise,
			this.#syncBuffer,
			this.#randomVector,
			this.#stats,
			fsHz,
			channels,
		);
		this.#merge = new Merge(fsHz, channels, this.#expand, this.#syncBuffer);
	}

	#setSampleRateAndChannels(fsHz: number, channels: number) {
		if (fsHz !== 8000 && fsHz !== 16000 && fsHz !== 32000 && fsHz !== 48000) {
			throw new RangeError(`NetEq can't run at ${fsHz} Hz`);
		}
		if (!Number.isInteger(channels) || channels < 1 || channels > MAX_NUMBER_OF_AUDIO_CHANNELS) {
			throw new RangeError(`NetEq can't play ${channels} channels`);
		}
		this.#outputSizeSamples = fsHz / 100;
		if (channels * this.#outputSizeSamples > MAX_DATA_SIZE_SAMPLES) {
			throw new RangeError("10 ms of this many channels does not fit in an audio frame");
		}
		this.#stats.endExpandEvent(this.#fsHz);
		this.#fsHz = fsHz;
		this.#fsMult = fsHz / 8000;
		this.#decoderFrameLength = 3 * this.#outputSizeSamples;
		this.#lastMode = "normal";

		this.#algorithmBuffer = new AudioMultiVector(channels);
		this.#syncBuffer = new SyncBuffer(channels, SYNC_BUFFER_SIZE * this.#fsMult);
		this.#backgroundNoise = new BackgroundNoise(channels);
		this.#randomVector.reset();
		this.#updatePlcComponents(fsHz, channels);
		this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - this.#expand.overlapLength;

		this.#normal = new Normal(fsHz, this.#backgroundNoise, this.#expand, this.#stats);
		this.#accelerate = this.#accelerateFactory(fsHz, channels, this.#backgroundNoise);
		this.#preemptiveExpand = this.#preemptiveExpandFactory(
			fsHz,
			channels,
			this.#backgroundNoise,
			this.#expand.overlapLength,
		);

		if (this.#decodedBuffer.length < MAX_FRAME_SIZE * channels) {
			this.#decodedBuffer = new Int16Array(MAX_FRAME_SIZE * channels);
		}
		this.#controller.setSampleRate(this.#fsHz, this.#outputSizeSamples);
	}

	#lastOutputType(): OutputType {
		if (this.#lastMode === "codecInternalCng" || this.#lastMode === "rfc3389Cng") {
			return "cng";
		}
		if (this.#lastMode === "expand" && this.#expand.muteFactor(0) === 0) {
			return "plcCng";
		}
		if (this.#lastMode === "expand") {
			return "plc";
		}
		if (this.#lastMode === "codecPlc") {
			return "codecPlc";
		}
		return "normalSpeech";
	}

	#toPacketArrivedInfo(packet: Packet): PacketArrivedInfo {
		const decoderInfo = this.#decoderDatabase.getDecoderInfo(packet.payloadType);
		return {
			isCngOrDtmf: decoderInfo !== void 0 && (decoderInfo.isComfortNoise || decoderInfo.isDtmf),
			packetLengthSamples: packet.frame ? packet.frame.duration : this.#decoderFrameLength,
			mainTimestamp: packet.timestamp,
			mainSequenceNumber: packet.sequenceNumber,
			isDtx: packet.frame?.isDtxPacket ?? false,
			bufferFlush: false,
		};
	}
}

export { OTHER_ERROR as NETEQ_OTHER_ERROR };
