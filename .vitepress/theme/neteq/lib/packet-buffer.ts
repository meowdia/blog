// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/packet_buffer.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { type Packet, priorityEquals } from "./packet.ts";
import type { TickTimer } from "./tick-timer.ts";

export interface SmartFlushingConfig {
	targetLevelThresholdMs: number;
	targetLevelMultiplier: number;
}

export const SMART_FLUSHING_DEFAULTS: Readonly<SmartFlushingConfig> = {
	targetLevelThresholdMs: 600,
	targetLevelMultiplier: 1,
};

export interface PacketBufferStatistics {
	packetsDiscarded(numPackets: number): void;
	secondaryPacketsDiscarded(numPackets: number): void;
	flushedPacketBuffer(): void;
}

export interface ComfortNoiseLookup {
	isComfortNoise(rtpPayloadType: number): boolean;
}

export interface TimestampResult {
	returnCode: number;
	nextTimestamp?: number;
}

// IsNewerTimestamp from modules/include/module_common_types_public.h.
export function isNewerTimestamp(timestamp: number, prevTimestamp: number) {
	const difference = (timestamp - prevTimestamp) >>> 0;
	if (difference === 0x80000000) {
		return timestamp > prevTimestamp;
	}
	return timestamp !== prevTimestamp && difference < 0x80000000;
}

const intToSizeT = (value: number) => (value < 0 ? value + 2 ** 64 : value);

function doubleToSizeT(value: number) {
	if (Number.isNaN(value) || value <= -(2 ** 63)) {
		return 2 ** 63;
	}
	if (value >= 2 ** 64) {
		return 0;
	}
	return intToSizeT(Math.trunc(value));
}

export class PacketBuffer {
	static readonly OK = 0;
	static readonly FLUSHED = 1;
	static readonly PARTIAL_FLUSH = 2;
	static readonly NOT_FOUND = 3;
	static readonly BUFFER_EMPTY = 4;
	static readonly INVALID_PACKET = 5;
	static readonly INVALID_POINTER = 6;

	readonly #smartFlushingConfig: SmartFlushingConfig | undefined;
	#maxNumberOfPackets: number;
	#buffer: Packet[] = [];
	readonly #tickTimer: TickTimer;
	readonly #stats: PacketBufferStatistics;

	constructor(
		maxNumberOfPackets: number,
		tickTimer: TickTimer,
		stats: PacketBufferStatistics,
		smartFlushing?: Partial<SmartFlushingConfig>,
	) {
		this.#smartFlushingConfig = smartFlushing && { ...SMART_FLUSHING_DEFAULTS, ...smartFlushing };
		this.#maxNumberOfPackets = maxNumberOfPackets;
		this.#tickTimer = tickTimer;
		this.#stats = stats;
	}

	flush() {
		for (const packet of this.#buffer) {
			this.#logPacketDiscarded(packet.priority.codecLevel);
		}
		this.#buffer = [];
		this.#stats.flushedPacketBuffer();
	}

	partialFlush(targetLevelMs: number, sampleRate: number, lastDecodedLength: number) {
		let targetLevelSamples = Math.min(
			Math.trunc(Math.imul(targetLevelMs, sampleRate | 0) / 1000),
			Math.floor((this.#maxNumberOfPackets * lastDecodedLength) / 2) | 0,
		);
		if (this.#smartFlushingConfig) {
			targetLevelSamples = Math.max(
				targetLevelSamples,
				Math.trunc(Math.imul(this.#smartFlushingConfig.targetLevelThresholdMs, sampleRate | 0) / 1000),
			);
		}
		const limit = intToSizeT(targetLevelSamples);
		while (
			this.#buffer.length > 0 &&
			(this.getSpanSamples(lastDecodedLength, sampleRate, false) > limit ||
				this.#buffer.length > Math.floor(this.#maxNumberOfPackets / 2))
		) {
			this.#logPacketDiscarded(this.#buffer[0]?.priority.codecLevel ?? 0);
			this.#buffer.shift();
		}
	}

	setMaxNumberOfPackets(maxNumberOfPackets: number) {
		this.#maxNumberOfPackets = maxNumberOfPackets;
		while (this.#buffer.length > this.#maxNumberOfPackets) {
			this.discardNextPacket();
		}
	}

	get empty() {
		return this.#buffer.length === 0;
	}

	insertPacket(packet: Packet, lastDecodedLength: number, sampleRate: number, targetLevelMs: number) {
		if (packet.empty) {
			return PacketBuffer.INVALID_PACKET;
		}
		let returnValue = PacketBuffer.OK;
		packet.waitingTime = this.#tickTimer.getNewStopwatch();

		const config = this.#smartFlushingConfig;
		const spanThreshold = config
			? doubleToSizeT(
					(config.targetLevelMultiplier * Math.max(config.targetLevelThresholdMs, targetLevelMs) * (sampleRate | 0)) /
						1000,
				)
			: 0;
		const smartFlush = config !== void 0 && this.getSpanSamples(lastDecodedLength, sampleRate, false) >= spanThreshold;
		if (this.#buffer.length >= this.#maxNumberOfPackets || smartFlush) {
			if (config) {
				this.partialFlush(targetLevelMs, sampleRate, lastDecodedLength);
				returnValue = PacketBuffer.PARTIAL_FLUSH;
			} else {
				this.flush();
				returnValue = PacketBuffer.FLUSHED;
			}
		}

		let at = this.#buffer.length;
		while (at > 0 && packet.lessThan(this.#buffer[at - 1] as Packet)) {
			at--;
		}
		if (at > 0 && packet.timestamp === this.#buffer[at - 1]?.timestamp) {
			this.#logPacketDiscarded(packet.priority.codecLevel);
			return returnValue;
		}
		const after = this.#buffer[at];
		if (after && packet.timestamp === after.timestamp) {
			this.#logPacketDiscarded(after.priority.codecLevel);
			this.#buffer.splice(at, 1);
		}
		this.#buffer.splice(at, 0, packet);
		return returnValue;
	}

	nextTimestamp(): TimestampResult {
		const first = this.#buffer[0];
		if (!first) {
			return { returnCode: PacketBuffer.BUFFER_EMPTY };
		}
		return { returnCode: PacketBuffer.OK, nextTimestamp: first.timestamp };
	}

	nextHigherTimestamp(timestamp: number): TimestampResult {
		if (this.#buffer.length === 0) {
			return { returnCode: PacketBuffer.BUFFER_EMPTY };
		}
		for (const packet of this.#buffer) {
			if (packet.timestamp >= timestamp) {
				return { returnCode: PacketBuffer.OK, nextTimestamp: packet.timestamp };
			}
		}
		return { returnCode: PacketBuffer.NOT_FOUND };
	}

	peekNextPacket(): Packet | undefined {
		return this.#buffer[0];
	}

	getNextPacket(): Packet | undefined {
		return this.#buffer.shift();
	}

	discardNextPacket() {
		const first = this.#buffer[0];
		if (!first) {
			return PacketBuffer.BUFFER_EMPTY;
		}
		this.#logPacketDiscarded(first.priority.codecLevel);
		this.#buffer.shift();
		return PacketBuffer.OK;
	}

	discardOldPackets(timestampLimit: number, horizonSamples: number) {
		this.#buffer = this.#buffer.filter((packet) => {
			if (
				timestampLimit === packet.timestamp ||
				!PacketBuffer.isObsoleteTimestamp(packet.timestamp, timestampLimit, horizonSamples)
			) {
				return true;
			}
			this.#logPacketDiscarded(packet.priority.codecLevel);
			return false;
		});
	}

	discardAllOldPackets(timestampLimit: number) {
		this.discardOldPackets(timestampLimit, 0);
	}

	discardPacketsWithPayloadType(payloadType: number) {
		this.#buffer = this.#buffer.filter((packet) => {
			if (packet.payloadType !== payloadType) {
				return true;
			}
			this.#logPacketDiscarded(packet.priority.codecLevel);
			return false;
		});
	}

	get numPacketsInBuffer() {
		return this.#buffer.length;
	}

	numSamplesInBuffer(lastDecodedLength: number) {
		let numSamples = 0;
		let lastDuration = lastDecodedLength;
		for (const packet of this.#buffer) {
			if (packet.frame) {
				if (!priorityEquals(packet.priority, { codecLevel: 0, redLevel: 0 })) {
					continue;
				}
				const duration = packet.frame.duration;
				if (duration > 0) {
					lastDuration = duration;
				}
			}
			numSamples += lastDuration;
		}
		return numSamples;
	}

	getSpanSamples(lastDecodedLength: number, sampleRate: number, countWaitingTime: boolean) {
		const first = this.#buffer[0];
		const last = this.#buffer.at(-1);
		if (!first || !last) {
			return 0;
		}
		let span = (last.timestamp - first.timestamp) >>> 0;
		const waitingTimeSamples = (last.waitingTime?.elapsedMs ?? 0) * Math.floor(sampleRate / 1000);
		if (countWaitingTime) {
			span += waitingTimeSamples;
		} else if (last.frame && last.frame.duration > 0) {
			let duration = last.frame.duration;
			if (last.frame.isDtxPacket) {
				duration = Math.max(duration, waitingTimeSamples);
			}
			span += duration;
		} else {
			span += lastDecodedLength;
		}
		return span;
	}

	containsDtxOrCngPacket(decoderDatabase: ComfortNoiseLookup) {
		for (const packet of this.#buffer) {
			if (packet.frame?.isDtxPacket || decoderDatabase.isComfortNoise(packet.payloadType)) {
				return true;
			}
		}
		return false;
	}

	static isObsoleteTimestamp(timestamp: number, timestampLimit: number, horizonSamples: number) {
		return (
			isNewerTimestamp(timestampLimit, timestamp) &&
			(horizonSamples === 0 || isNewerTimestamp(timestamp, (timestampLimit - horizonSamples) >>> 0))
		);
	}

	#logPacketDiscarded(codecLevel: number) {
		if (codecLevel > 0) {
			this.#stats.secondaryPacketsDiscarded(1);
		} else {
			this.#stats.packetsDiscarded(1);
		}
	}
}

export function parseSmartFlushingConfig(text: string): SmartFlushingConfig | undefined {
	let enabled = false;
	const config = { ...SMART_FLUSHING_DEFAULTS };
	let i = 0;
	while (i < text.length) {
		const valueEnd = findOrEnd(text, i, ",");
		const keyEnd = Math.min(valueEnd, findOrEnd(text, i, ":"));
		const key = text.slice(i, keyEnd);
		const value = valueEnd >= keyEnd + 1 ? text.slice(keyEnd + 1, valueEnd) : "";
		i = valueEnd + 1;
		if (key === "enabled") {
			enabled = parseBool(value) ?? enabled;
		} else if (key === "target_level_threshold_ms") {
			config.targetLevelThresholdMs = parseInt32(value) ?? config.targetLevelThresholdMs;
		} else if (key === "target_level_multiplier") {
			config.targetLevelMultiplier = parseDouble(value) ?? config.targetLevelMultiplier;
		}
	}
	return enabled ? config : void 0;
}

function findOrEnd(text: string, start: number, delimiter: string) {
	const at = text.indexOf(delimiter, start);
	return at < 0 ? text.length : at;
}

function parseBool(text: string) {
	if (text === "true" || text === "1") {
		return true;
	}
	if (text === "false" || text === "0") {
		return false;
	}
	return void 0;
}

const cString = (text: string) => {
	const end = text.indexOf("\0");
	return end < 0 ? text : text.slice(0, end);
};

const skipSpace = (text: string, at: number) => {
	while (at < text.length && " \t\n\v\f\r".includes(text.charAt(at))) {
		at++;
	}
	return at;
};

const isDigit = (c: string) => c >= "0" && c <= "9";
const isHexDigit = (c: string) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");

function parseInt32(value: string) {
	const text = cString(value);
	let at = skipSpace(text, 0);
	const start = at;
	if (text.charAt(at) === "+" || text.charAt(at) === "-") {
		at++;
	}
	const digitsStart = at;
	while (at < text.length && isDigit(text.charAt(at))) {
		at++;
	}
	if (at === digitsStart) {
		return void 0;
	}
	const parsed = BigInt(text.slice(start, at));
	return parsed >= -(2n ** 31n) && parsed < 2n ** 31n ? Number(parsed) : void 0;
}

function parseDouble(value: string) {
	const text = cString(value);
	const scanned = scanDouble(text, skipSpace(text, 0));
	if (!scanned) {
		return void 0;
	}
	return text.charAt(skipSpace(text, scanned.end)) === "%" ? scanned.value / 100 : scanned.value;
}

function scanDouble(text: string, start: number): { value: number; end: number } | undefined {
	let at = start;
	let negative = false;
	if (text.charAt(at) === "+" || text.charAt(at) === "-") {
		negative = text.charAt(at) === "-";
		at++;
	}
	const sign = negative ? -1 : 1;
	const lower = (offset: number) => text.charAt(at + offset).toLowerCase();
	if (lower(0) === "n") {
		if (lower(1) !== "a" || lower(2) !== "n") {
			return void 0;
		}
		at += 3;
		if (text.charAt(at) === "(") {
			let end = at + 1;
			while (end < text.length && /[0-9A-Za-z_]/.test(text.charAt(end))) {
				end++;
			}
			if (text.charAt(end) !== ")") {
				return void 0;
			}
			at = end + 1;
		}
		return { value: Number.NaN, end: at };
	}
	if (lower(0) === "i") {
		if (lower(1) !== "n" || lower(2) !== "f") {
			return void 0;
		}
		at += 3;
		if (lower(0) === "i") {
			if (text.slice(at, at + 5).toLowerCase() !== "inity") {
				return void 0;
			}
			at += 5;
		}
		return { value: sign * Number.POSITIVE_INFINITY, end: at };
	}
	let hex = false;
	let gotDigit = false;
	let gotDot = false;
	let gotExponent = false;
	const numberStart = at;
	if (text.charAt(at) === "0") {
		at++;
		if (lower(0) === "x") {
			hex = true;
			at++;
		} else {
			gotDigit = true;
		}
	}
	const exponentChar = hex ? "p" : "e";
	for (; at < text.length; at++) {
		const c = text.charAt(at);
		if (isDigit(c) || (!gotExponent && hex && isHexDigit(c))) {
			gotDigit = true;
		} else if (gotExponent && lower(-1) === exponentChar && (c === "+" || c === "-")) {
		} else if (gotDigit && !gotExponent && c.toLowerCase() === exponentChar) {
			gotExponent = true;
			gotDot = true;
		} else if (!gotDot && c === ".") {
			gotDot = true;
		} else {
			break;
		}
	}
	const token = text.slice(numberStart, at);
	if (token === "" || (hex && token.length === 2)) {
		return void 0;
	}
	const value = hex ? parseHexFloat(token.slice(2)) : parseDecimalFloat(token);
	return value === void 0 ? void 0 : { value: sign * value, end: at };
}

function parseDecimalFloat(token: string) {
	if (!/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(token)) {
		return void 0;
	}
	return Number(token);
}

function parseHexFloat(token: string) {
	const match = /^([0-9a-f]*)\.?([0-9a-f]*)(?:p([+-]?\d+))?$/i.exec(token);
	if (!match) {
		return void 0;
	}
	const [, whole = "", fraction = "", exponent = "0"] = match;
	const mantissa = BigInt(`0x0${whole}${fraction}`);
	if (mantissa === 0n) {
		return 0;
	}
	return scaleBigInt(mantissa, Number(exponent) - 4 * fraction.length);
}

function scaleBigInt(mantissa: bigint, exponent: number) {
	const bits = mantissa.toString(2).length;
	const top = exponent + bits - 1;
	if (top > 1023) {
		return Number.POSITIVE_INFINITY;
	}
	if (top < -1075) {
		return 0;
	}
	const precision = top >= -1022 ? 53 : 53 - (-1022 - top);
	let shift = bits - precision;
	let rounded = mantissa;
	if (shift > 0) {
		const big = BigInt(shift);
		const remainder = mantissa & ((1n << big) - 1n);
		const half = 1n << (big - 1n);
		rounded = mantissa >> big;
		if (remainder > half || (remainder === half && (rounded & 1n) === 1n)) {
			rounded++;
		}
	} else {
		shift = 0;
	}
	const scale = exponent + shift;
	return Number(rounded) * 2 ** Math.ceil(scale / 2) * 2 ** Math.floor(scale / 2);
}
