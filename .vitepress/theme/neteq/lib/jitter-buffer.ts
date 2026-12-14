// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from modules/audio_coding/neteq/neteq_impl.cc and packet_buffer.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { MAX_NUMBER_OF_AUDIO_CHANNELS } from "./audio-multi-vector.ts";
import { DecisionLogic, type Operation } from "./decision-logic.ts";
import { FloatTimeStretch } from "./float-time-stretch.ts";
import { NetEqStretcher } from "./neteq-stretcher.ts";
import { SeqNumUnwrapper } from "./sequence-number-unwrapper.ts";

const MAX_GAP_MS = 1000;
const NETEQ_BLOCK_MS = 10;

export interface Decoder<P> {
	decode(packet?: P): readonly Float32Array[];
	recover?(packet: P, back: number): readonly Float32Array[] | undefined;
}

export type Played = "decoded" | "recovered" | "concealed" | "filler" | "skipped";
export type Trace = (timestamp: number, played: Played, audio?: readonly Float32Array[]) => void;

export interface JitterBufferStats {
	decoded: number;
	recovered: number;
	concealed: number;
	filler: number;
	skipped: number;
	late: number;
	insertedSamples: number;
	removedSamples: number;
}

export interface Stretcher {
	readonly requiredSamples: number;
	readonly maxChange: number;
	accelerate(block: readonly Float32Array[], fast: boolean): Float32Array[] | undefined;
	expand(block: readonly Float32Array[], played: number): Float32Array[] | undefined;
	played?(output: readonly Float32Array[], stretched: boolean): void;
}

export interface JitterBufferOptions {
	sampleRate: number;
	channels?: number;
	frameDuration?: number;
	outputSamples?: number;
	minimumDelay?: number;
	maximumDelay?: number;
	maxExtraDelay?: number;
	trace?: Trace;
	stretcher?: (sampleRate: number, channels: number) => Stretcher;
}

export interface Arrival {
	arrival?: number;
	sequenceNumber?: number;
	redundancy?: number;
}

export class JitterBuffer<P = Uint8Array> {
	#decoder: Decoder<P>;
	#channels: number;
	#frameSamples: number;
	#frameMs: number;
	#outputSamples: number;
	#outputMs: number;
	#decisionOffset: number;
	#maxGap: number;
	#maxExtra: number;
	#maxBorrowed: number;
	#trace: Trace | undefined;
	#logic: DecisionLogic;
	#stretcher: Stretcher;
	#stats: JitterBufferStats = {
		decoded: 0,
		recovered: 0,
		concealed: 0,
		filler: 0,
		skipped: 0,
		late: 0,
		insertedSamples: 0,
		removedSamples: 0,
	};
	#timestamps = new SeqNumUnwrapper(2 ** 32);
	#origin: number | undefined;
	#sequences = new SeqNumUnwrapper(2 ** 16);
	#newestSent: { sequence: number; index: number } | undefined;
	#packets = new Map<number, P>();
	#arrived = new Map<number, number>();
	#next = 0;
	#newest = -1;
	#highest = -1;
	#lost = new Set<number>();
	#started = false;
	#held: Float32Array[];
	#size = 0;
	#played: Float32Array[];
	#generated = 0;
	#pulls = 0;
	#pulledAt: number | undefined;
	#startedAt: number | undefined;
	#offset = 0;
	#time = 0;
	#playoutDelay = 0;

	constructor(decoder: Decoder<P>, options: JitterBufferOptions) {
		const { sampleRate, channels = 1, frameDuration = 20, maxExtraDelay = 1000 } = options;
		this.#logic = new DecisionLogic({ clock: { now: () => this.#time }, sampleRate });
		this.#stretcher = (
			options.stretcher ??
			((rate, count) =>
				count <= MAX_NUMBER_OF_AUDIO_CHANNELS ? new NetEqStretcher(rate, count) : new FloatTimeStretch(rate))
		)(sampleRate, channels);
		const perMs = sampleRate / 1000;
		if (!Number.isInteger(channels) || channels < 1) {
			throw new RangeError("There must be at least one channel");
		}
		if (!Number.isInteger(frameDuration * perMs) || frameDuration <= 0) {
			throw new RangeError("A frame must be a whole number of samples long");
		}
		const outputSamples = options.outputSamples ?? NETEQ_BLOCK_MS * perMs;
		if (!Number.isInteger(outputSamples) || outputSamples < 1) {
			throw new RangeError("Each pull must hand out a whole number of samples");
		}
		this.#decoder = decoder;
		this.#channels = channels;
		this.#frameMs = frameDuration;
		this.#frameSamples = frameDuration * perMs;
		this.#outputSamples = outputSamples;
		this.#outputMs = outputSamples / perMs;
		this.#decisionOffset = Math.max(0, outputSamples - NETEQ_BLOCK_MS * perMs);
		this.#maxGap = Math.max(1, Math.round(MAX_GAP_MS / frameDuration));
		this.#maxExtra = Math.max(1, Math.round(maxExtraDelay / frameDuration));
		this.#maxBorrowed = this.#stretcher.requiredSamples;
		this.#trace = options.trace;
		const capacity =
			2 * this.#frameSamples + outputSamples + this.#stretcher.requiredSamples + this.#stretcher.maxChange;
		this.#held = Array.from({ length: channels }, () => new Float32Array(capacity));
		this.#played = Array.from({ length: channels }, () => new Float32Array(this.#maxBorrowed));
		this.minimumDelay = options.minimumDelay ?? 0;
		this.maximumDelay = options.maximumDelay ?? 0;
	}

	get target() {
		return this.#logic.targetLevelMs;
	}

	get playoutDelay() {
		return this.#playoutDelay;
	}

	get held() {
		return this.#size;
	}

	get stats(): Readonly<JitterBufferStats> {
		return { ...this.#stats };
	}

	set minimumDelay(ms: number) {
		this.#logic.setMinimumDelay(ms);
	}

	set maximumDelay(ms: number) {
		this.#logic.setMaximumDelay(ms);
	}

	set baseMinimumDelay(ms: number) {
		this.#logic.setBaseMinimumDelay(ms);
	}

	push(timestamp: number, packet: P, arrival: Arrival = {}) {
		const unwrapped = this.#timestamps.unwrap(timestamp >>> 0);
		this.#origin ??= unwrapped;
		const offset = unwrapped - this.#origin;
		if (offset % this.#frameSamples !== 0) {
			throw new RangeError(`RTP timestamp ${timestamp} is not a whole number of frames from the first one`);
		}
		const index = offset / this.#frameSamples;
		const lost = this.#countLost(index, arrival.sequenceNumber);

		this.#time = this.#clock(arrival.arrival);
		if (index < this.#next - this.#maxGap) {
			this.#packets.clear();
			this.#arrived.clear();
			this.#lost.clear();
			this.#next = index;
			this.#newest = index - 1;
			this.#highest = index - 1;
			this.#started = false;
			this.#size = 0;
			this.#logic.softReset();
		}
		const missing = index - this.#highest - 1;
		if (missing > 0 && missing <= this.#maxGap && (lost === void 0 || lost === missing)) {
			for (let frame = this.#highest + 1; frame < index; frame++) {
				this.#lost.add(frame);
			}
		}
		this.#highest = Math.max(this.#highest, index);
		this.#lost.delete(index);
		const back = arrival.redundancy ?? 0;
		for (const frame of this.#lost) {
			if (frame < index - this.#maxGap) {
				this.#lost.delete(frame);
			} else if (frame >= index - back && frame < index) {
				this.#lost.delete(frame);
				this.#logic.arrived(this.#rtp(frame * this.#frameSamples), this.#frameSamples);
			}
		}
		this.#logic.arrived(this.#rtp(index * this.#frameSamples), this.#frameSamples);
		if (index < this.#next) {
			this.#stats.late++;
			return;
		}
		if (!this.#packets.has(index)) {
			this.#packets.set(index, packet);
			this.#arrived.set(index, this.#time);
			this.#newest = Math.max(this.#newest, index);
		}
	}

	pull(now?: number): Float32Array[] | undefined {
		if (this.#pulledAt === void 0 && now !== void 0) {
			this.#offset = this.#clock(now) - this.#outputMs;
		}
		this.#pulls++;
		this.#pulledAt = now;
		this.#time = this.#offset + this.#pulls * this.#outputMs;
		const targetFrames = Math.ceil(this.target / this.#frameMs);
		if (this.#newest - this.#next > this.#maxExtra + targetFrames) {
			this.#advance(this.#newest - targetFrames);
		}
		if (!this.#started) {
			if (this.#newest < this.#next) {
				return void 0;
			}
			this.#started = true;
		}

		const playout = this.#next * this.#frameSamples - this.#size;
		this.#playoutDelay = this.#logic.playoutDelayMs(this.#rtp(playout));
		let stretched = false;
		const operation = this.#packets.has(this.#next)
			? this.#logic.expectedPacketAvailable(this.#rtp(playout + this.#decisionOffset), false)
			: "normal";
		if (operation !== "normal") {
			while (this.#size < this.#stretcher.requiredSamples && this.#packets.has(this.#next)) {
				this.#fill();
			}
			stretched = this.#stretch(operation);
		}
		while (this.#size < this.#outputSamples) {
			this.#fill();
		}
		const output = this.#held.map((held) => held.slice(0, this.#outputSamples));
		for (const held of this.#held) {
			held.copyWithin(0, this.#outputSamples, this.#size);
		}
		this.#size -= this.#outputSamples;
		this.#remember(output);
		this.#stretcher.played?.(output, stretched);
		return output;
	}

	reset() {
		this.#timestamps.reset();
		this.#origin = void 0;
		this.#sequences.reset();
		this.#newestSent = void 0;
		this.#packets.clear();
		this.#arrived.clear();
		this.#lost.clear();
		this.#next = 0;
		this.#newest = -1;
		this.#highest = -1;
		this.#started = false;
		this.#size = 0;
		this.#generated = 0;
		this.#logic.softReset();
	}

	#countLost(index: number, sequenceNumber: number | undefined) {
		if (sequenceNumber === void 0) {
			return void 0;
		}
		const sequence = this.#sequences.unwrap(sequenceNumber & 0xffff);
		const newest = this.#newestSent;
		const lost = newest && index > newest.index ? Math.max(0, sequence - newest.sequence - 1) : 0;
		if (!newest || sequence > newest.sequence) {
			this.#newestSent = { sequence, index: Math.max(index, newest?.index ?? index) };
		}
		return lost;
	}

	#rtp(position: number) {
		return ((this.#origin ?? 0) + position) >>> 0;
	}

	#clock(now?: number) {
		if (now === void 0) {
			return this.#offset + this.#pulls * this.#outputMs;
		}
		if (this.#pulledAt === void 0) {
			this.#startedAt ??= now;
			return now - this.#startedAt;
		}
		return this.#offset + this.#pulls * this.#outputMs + Math.max(0, Math.min(this.#outputMs, now - this.#pulledAt));
	}

	#remember(output: readonly Float32Array[]) {
		const kept = this.#maxBorrowed;
		const length = this.#outputSamples;
		this.#played.forEach((played, channel) => {
			const out = output[channel] ?? new Float32Array(length);
			if (length >= kept) {
				played.set(out.subarray(length - kept));
			} else {
				played.copyWithin(0, length);
				played.set(out, kept - length);
			}
		});
	}

	#stretch(operation: Exclude<Operation, "normal">): boolean {
		const required = this.#stretcher.requiredSamples;
		const borrowed = operation === "preemptiveExpand" ? Math.max(0, required - this.#size) : 0;
		if (this.#size + borrowed < required) {
			return false;
		}
		const block = this.#held.map((held, channel) => {
			const joined = new Float32Array(borrowed + this.#size);
			joined.set((this.#played[channel] as Float32Array).subarray(this.#maxBorrowed - borrowed));
			joined.set(held.subarray(0, this.#size), borrowed);
			return joined;
		});
		const stretched =
			operation === "preemptiveExpand"
				? this.#stretcher.expand(block, borrowed)
				: this.#stretcher.accelerate(block, operation === "fastAccelerate");
		const length = stretched?.[0]?.length;
		if (!stretched || length === void 0 || length - borrowed > (this.#held[0] as Float32Array).length) {
			return false;
		}
		const change = length - (block[0] as Float32Array).length;
		this.#held.forEach((held, channel) => {
			held.set((stretched[channel] as Float32Array).subarray(borrowed));
		});
		this.#size = length - borrowed;
		this.#logic.timeStretched();
		if (change > 0) {
			this.#stats.insertedSamples += change;
		} else {
			this.#stats.removedSamples -= change;
		}
		return true;
	}

	#fill() {
		const frame = this.#produce();
		this.#held.forEach((held, channel) => {
			held.set(frame[channel] as Float32Array, this.#size);
		});
		this.#size += this.#frameSamples;
	}

	#produce() {
		if (this.#newest < this.#next) {
			this.#stats.filler++;
			this.#generated += this.#frameSamples;
			return this.#emit(this.#next, "filler", this.#decoder.decode());
		}
		let frame = this.#play(this.#next);
		if (!frame) {
			const above = this.#logic.aboveTargetDelay(this.#waiting());
			while (!frame && this.#next < this.#newest && (above || this.#generated >= this.#frameSamples)) {
				this.#generated = Math.max(0, this.#generated - this.#frameSamples);
				this.#skip();
				frame = this.#play(this.#next);
			}
		}
		if (!frame) {
			this.#stats.concealed++;
			frame = this.#emit(this.#next, "concealed", this.#decoder.decode());
		}
		this.#advance(this.#next + 1);
		return frame;
	}

	#waiting() {
		let first = this.#next;
		while (first < this.#newest && !this.#packets.has(first)) {
			first++;
		}
		return (this.#newest - first) * this.#frameMs + this.#time - (this.#arrived.get(this.#newest) ?? this.#time);
	}

	#play(index: number) {
		const packet = this.#packets.get(index);
		if (packet !== void 0) {
			this.#stats.decoded++;
			this.#generated = 0;
			return this.#emit(index, "decoded", this.#decoder.decode(packet));
		}
		const recover = this.#decoder.recover?.bind(this.#decoder);
		for (let ahead = 1; recover && ahead <= this.#maxGap && index + ahead <= this.#newest; ahead++) {
			const carrier = this.#packets.get(index + ahead);
			if (carrier === void 0) {
				continue;
			}
			const frame = recover(carrier, ahead);
			if (frame) {
				this.#stats.recovered++;
				this.#generated = 0;
				return this.#emit(index, "recovered", frame);
			}
		}
		return void 0;
	}

	#emit(index: number, played: Played, frame: readonly Float32Array[]) {
		if (frame.length !== this.#channels || frame.some((channel) => channel.length !== this.#frameSamples)) {
			throw new RangeError(
				`The decoder must return ${this.#channels} channel(s) of ${this.#frameSamples} samples for every frame`,
			);
		}
		this.#trace?.(this.#rtp(index * this.#frameSamples), played, frame);
		return frame;
	}

	#skip() {
		this.#stats.skipped++;
		this.#trace?.(this.#rtp(this.#next * this.#frameSamples), "skipped");
		this.#advance(this.#next + 1);
	}

	#advance(next: number) {
		for (const index of this.#packets.keys()) {
			if (index < next) {
				this.#packets.delete(index);
				this.#arrived.delete(index);
			}
		}
		this.#next = next;
	}
}
