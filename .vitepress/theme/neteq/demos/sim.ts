// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import type {
	AudioDecoder,
	Clock,
	DelayManagerConfig,
	DelayManagerInterface,
	NetEqLifetimeStatistics,
	NetEqOperation,
	NetEqOptions,
	NetEqStatus,
	OutputSpeechType,
	PacketArrivedInfo,
	ParseResult,
	StretchResult,
	StretchReturnCode,
} from "../lib/index.ts";
import {
	Accelerate,
	AudioMultiVector,
	BackgroundNoise,
	createAudioFrame,
	DELAY_MANAGER_DEFAULTS,
	DecisionLogic,
	DelayManager,
	Histogram,
	NetEq,
	PreemptiveExpand,
	ReorderOptimizer,
} from "../lib/index.ts";

type Setting = number | [number, number][];
export interface Network<S extends Setting = Setting> {
	base?: S;
	jitter?: S;
	loss?: S;
	reorder?: S;
	burst?: number;
	outages?: [number, number][];
	stalls?: [number, number][];
}
export interface Arrival {
	seq: number;
	sent: number;
	arrival: number | undefined;
	resent?: boolean;
}
type PacketKind = "speech" | "unsent" | "dtx";
interface PacketTrace extends Arrival {
	kind: PacketKind;
	insertTick?: number;
	decodeTick?: number;
	recovered: boolean;
	carrier?: number;
}
interface Payload {
	seq: number;
	pcm: Int16Array;
	copies?: Int16Array[];
	dtx?: number;
}
interface PlaybackOptions {
	packets?: Int16Array[];
	watch?: boolean;
	fec?: boolean;
	copies?: number;
	firstSequenceNumber?: number;
	silentPlc?: boolean;
	noTimeStretching?: boolean;
	fastAccelerate?: boolean;
	dtx?: ReturnType<typeof dtxPlan>;
	dtxAsSpeech?: boolean;
	minDelayMs?: number;
	maxDelayMs?: number;
	delayManager?: Partial<DelayManagerConfig>;
	endWithAudio?: boolean;
}
export interface DelayUpdate {
	ms: number;
	timestamp?: number;
	sent?: number;
	delay: number;
	reordered: boolean;
	target: number;
	added?: number;
	histogram?: Float32Array;
	underrun: number;
	reorder?: number;
	mirrored: number;
}
export type NetEqRun = ReturnType<typeof playNetEq>;
export type StretchKind = "accelerate" | "preemptiveExpand";

export const RATE = 48000;
export const PACKET_MS = 20;
export const TICK_MS = 10;
export const PACKET_SAMPLES = (RATE * PACKET_MS) / 1000;
export const TICK_SAMPLES = (RATE * TICK_MS) / 1000;
const PAYLOAD_TYPE = 111;

export const BUCKET_MS = 20;
export const BUCKETS = 100;
const Q15 = 1 << 15;
const Q30 = 1 << 30;

export function rng(seed: number) {
	let s = seed >>> 0 || 1;
	return () => {
		s ^= s << 13;
		s ^= s >>> 17;
		s ^= s << 5;
		return (s >>> 0) / 4294967296;
	};
}

export function packetize(source: Float32Array) {
	const count = Math.floor(source.length / PACKET_SAMPLES);
	const packets = [];
	for (let i = 0; i < count; i++) {
		const pcm = new Int16Array(PACKET_SAMPLES);
		for (let j = 0; j < PACKET_SAMPLES; j++) {
			pcm[j] = Math.max(-32768, Math.min(32767, Math.round(source[i * PACKET_SAMPLES + j] * 32767)));
		}
		packets.push(pcm);
	}
	return packets;
}

const loudness = (pcm: Int16Array) => {
	let sum = 0;
	for (const v of pcm) {
		sum += v * v;
	}
	return Math.sqrt(sum / pcm.length);
};

export function dtxPlan(packets: Int16Array[], { quietShare = 0.02, hangover = 10, refresh = 20 } = {}) {
	const loud = packets.map(loudness);
	const limit = Math.max(...loud) * quietShare;
	const kinds: PacketKind[] = [];
	const levels = [];
	let quiet = 0;
	let sinceDtx = 0;
	for (let i = 0; i < packets.length; i++) {
		quiet = loud[i] < limit ? quiet + 1 : 0;
		if (quiet <= hangover) {
			kinds.push("speech");
			sinceDtx = 0;
			continue;
		}
		if (sinceDtx % refresh === 0) {
			kinds.push("dtx");
			const recent = loud.slice(Math.max(0, i - hangover), i);
			levels[i] = recent.reduce((a, b) => a + b, 0) / recent.length;
		} else {
			kinds.push("unsent");
		}
		sinceDtx++;
	}
	return { kinds, levels };
}

function at(setting: Setting, ms: number) {
	if (!Array.isArray(setting)) {
		return setting;
	}
	let value = setting[0][1];
	for (const [from, v] of setting) {
		if (ms >= from) {
			value = v;
		}
	}
	return value;
}

export function network(count: number, net: Network, seed = 1): Arrival[] {
	const delayRandom = rng(seed);
	const lossRandom = rng(seed * 7919 + 13);
	const reorderRandom = rng(seed * 104729 + 7);
	const arrivals = [];
	let head = 0;
	let more = 0;
	for (let seq = 0; seq < count; seq++) {
		const sent = seq * PACKET_MS;
		const first = lossRandom() < at(net.loss ?? 0, sent);
		let lost = first || more > 0;
		more = first ? (net.burst ?? 1) - 1 : Math.max(0, more - 1);
		for (const [from, to] of net.outages ?? []) {
			if (sent >= from && sent < to) {
				lost = true;
			}
		}
		let arrival = sent + at(net.base ?? 0, sent) - at(net.jitter ?? 0, sent) * Math.log(1 - delayRandom() * 0.999);
		for (const [from, to] of net.stalls ?? []) {
			if (sent >= from && sent < to) {
				arrival = Math.max(arrival, to + at(net.base ?? 0, sent));
			}
		}
		const overtaken = reorderRandom() < at(net.reorder ?? 0, sent);
		const extra = 30 + reorderRandom() * 50;
		if (overtaken) {
			arrival += extra;
		} else if (!lost) {
			arrival = Math.max(arrival, head + 0.25);
			head = arrival;
		}
		arrivals.push({ seq, sent, arrival: lost ? undefined : arrival });
	}
	return arrivals;
}

export const received = (packet: Arrival): packet is Arrival & { arrival: number } => packet.arrival !== undefined;
const inArrivalOrder = (arrivals: Arrival[]) =>
	arrivals.filter(received).sort((a, b) => a.arrival - b.arrival || a.seq - b.seq);

export function nack(arrivals: Arrival[], roundTripMs: number): Arrival[] {
	const order = inArrivalOrder(arrivals);
	return arrivals.map((a) => {
		const noticed = a.arrival === undefined ? order.find((b) => b.seq > a.seq) : undefined;
		return noticed ? { ...a, arrival: noticed.arrival + roundTripMs, resent: true } : a;
	});
}

export function playQueue(source: Float32Array, arrivals: Arrival[]) {
	const order = inArrivalOrder(arrivals);
	const ticks = Math.ceil(((order.at(-1)?.arrival ?? 0) + arrivals.length * PACKET_MS) / TICK_MS) + 2;
	const out = new Float32Array(ticks * TICK_SAMPLES);
	const position = new Int32Array(ticks).fill(-1);
	const queue = [];
	let newest = -1;
	let next = 0;
	let dropped = 0;
	let silent = 0;
	let started = -1;
	let end = 0;
	for (let tick = 0; tick < ticks; tick++) {
		while (next < order.length && order[next].arrival <= tick * TICK_MS) {
			const { seq } = order[next++];
			if (seq > newest) {
				queue.push(seq * PACKET_SAMPLES, seq * PACKET_SAMPLES + TICK_SAMPLES);
				newest = seq;
			} else {
				dropped++;
			}
		}
		const from = queue.shift();
		if (from !== undefined) {
			out.set(source.subarray(from, from + TICK_SAMPLES), tick * TICK_SAMPLES);
			position[tick] = from;
			started = started < 0 ? tick : started;
			end = tick + 1;
		} else if (started >= 0 && next < order.length) {
			silent++;
		}
	}
	return {
		out: out.subarray(0, end * TICK_SAMPLES),
		position: position.subarray(0, end),
		ticks: end,
		dropped,
		silentMs: silent * TICK_MS,
		lost: arrivals.length - order.length,
	};
}

export function playFixed(source: Float32Array, arrivals: Arrival[], delayMs: number) {
	const order = inArrivalOrder(arrivals);
	const fastest = Math.min(...order.map((a) => a.arrival - a.sent));
	const startMs = fastest + delayMs;
	const start = Math.round((startMs * RATE) / 1000);
	const ticks = Math.ceil(startMs / TICK_MS) + arrivals.length * 2 + 1;
	const out = new Float32Array(ticks * TICK_SAMPLES);
	const position = new Int32Array(ticks).fill(-1);
	const holes: { seq: number; lost: boolean }[] = [];
	for (const a of arrivals) {
		const slot = startMs + a.seq * PACKET_MS;
		if (a.arrival !== undefined && a.arrival <= slot) {
			out.set(source.subarray(a.seq * PACKET_SAMPLES, (a.seq + 1) * PACKET_SAMPLES), start + a.seq * PACKET_SAMPLES);
			const tick = Math.round(slot / TICK_MS);
			position[tick] = a.seq * PACKET_SAMPLES;
			position[tick + 1] = a.seq * PACKET_SAMPLES + TICK_SAMPLES;
		} else {
			holes.push({ seq: a.seq, lost: a.arrival === undefined });
		}
	}
	return {
		out,
		position,
		ticks,
		holes,
		late: holes.filter((hole) => !hole.lost).length,
		lost: arrivals.length - order.length,
		startMs,
		thresholdMs: delayMs,
	};
}

class HistogramMirror {
	readonly clock: Clock;
	readonly config: DelayManagerConfig;
	readonly histogram: Histogram;
	start?: number;
	max = 0;
	optimalDelayMs?: number;
	constructor(clock: Clock, config = DELAY_MANAGER_DEFAULTS) {
		this.clock = clock;
		this.config = config;
		this.histogram = new Histogram(BUCKETS, Math.trunc(Q15 * config.forgetFactor), config.startForgetWeight);
		this.histogram.reset();
	}
	update(relativeDelayMs: number) {
		let added: number | undefined;
		const interval = this.config.resampleIntervalMs;
		if (interval !== undefined) {
			this.start ??= this.clock.now();
			if (Math.trunc(this.clock.now() - this.start) > interval) {
				added = this.max;
				this.start = this.clock.now();
				this.max = 0;
			}
			this.max = Math.max(this.max, relativeDelayMs);
		} else {
			added = relativeDelayMs;
		}
		if (added === undefined) {
			return undefined;
		}
		const index = Math.trunc(added / BUCKET_MS);
		if (index < BUCKETS) {
			this.histogram.add(index);
		}
		this.optimalDelayMs = (1 + this.histogram.quantile(Math.trunc(Q30 * this.config.quantile))) * BUCKET_MS;
		return added;
	}
	snapshot() {
		const buckets = this.histogram.buckets;
		let last = buckets.length - 1;
		while (last > 0 && buckets[last] < Q30 / 10000) {
			last--;
		}
		return Float32Array.from(buckets.slice(0, last + 1), (b) => b / Q30);
	}
}

class WatchedDelayManager implements DelayManagerInterface {
	readonly clock: Clock;
	readonly inner: DelayManager;
	readonly mirror: HistogramMirror;
	readonly reorder?: ReorderOptimizer;
	readonly log: DelayUpdate[];
	constructor(clock: Clock, overrides: Partial<DelayManagerConfig> | undefined, log: DelayUpdate[]) {
		const config = { ...DELAY_MANAGER_DEFAULTS, ...overrides };
		this.inner = new DelayManager(clock, overrides);
		this.mirror = new HistogramMirror(clock, config);
		this.reorder = config.useReorderOptimizer
			? new ReorderOptimizer(
					Math.trunc(Q15 * config.reorderForgetFactor),
					config.msPerLossPercent,
					config.startForgetWeight,
				)
			: undefined;
		this.log = log;
		this.clock = clock;
	}
	get targetDelayMs() {
		return this.inner.targetDelayMs;
	}
	update(arrivalDelayMs: number, reordered: boolean, info: PacketArrivedInfo) {
		this.inner.update(arrivalDelayMs, reordered);
		const added = !this.reorder || !reordered ? this.mirror.update(arrivalDelayMs) : undefined;
		const underrun = this.mirror.optimalDelayMs ?? 80;
		this.reorder?.update(arrivalDelayMs, reordered, underrun);
		const reorder = this.reorder?.optimalDelayMs ?? 0;
		this.log.push({
			ms: this.clock.now(),
			timestamp: info.mainTimestamp,
			delay: arrivalDelayMs,
			reordered,
			target: this.inner.targetDelayMs,
			...(added === undefined ? {} : { added, histogram: this.mirror.snapshot() }),
			underrun,
			...(this.reorder ? { reorder } : {}),
			mirrored: Math.max(underrun, reorder),
		});
	}
	reset() {
		this.inner.reset();
	}
}

class WatchedDecisionLogic extends DecisionLogic {
	watch?: (status: NetEqStatus) => void;
	override getDecision(status: NetEqStatus) {
		this.watch?.(status);
		return super.getDecision(status);
	}
}

const readAll = (vector: AudioMultiVector, from = 0) => {
	const out = new Int16Array(vector.size - from);
	vector.readInterleavedFromIndex(from, out.length, out);
	return out;
};

interface StretchObservation {
	input: Int16Array;
	output: Int16Array;
	period: number;
	alike: number;
	activeSpeech: boolean;
	returnCode: StretchReturnCode;
}
type Observer = (samples: StretchObservation) => void;
type StretchArgs = [
	input: Int16Array,
	inputLength: number,
	peakIndex: number,
	bestCorrelation: number,
	activeSpeech: boolean,
	fastMode: boolean,
	output: AudioMultiVector,
];

function observeStretch(watch: Observer | undefined, args: StretchArgs, stretch: () => StretchReturnCode) {
	const [input, inputLength, peakIndex, bestCorrelation, activeSpeech, , output] = args;
	const before = output.size;
	const returnCode = stretch();
	watch?.({
		input: input.slice(0, inputLength),
		output: readAll(output, before),
		period: peakIndex,
		alike: bestCorrelation / 16384,
		activeSpeech,
		returnCode,
	});
	return returnCode;
}
class WatchedAccelerate extends Accelerate {
	watch?: Observer;
	protected override checkCriteriaAndStretch(...args: StretchArgs) {
		return observeStretch(this.watch, args, () => super.checkCriteriaAndStretch(...args));
	}
}
class WatchedPreemptiveExpand extends PreemptiveExpand {
	watch?: Observer;
	protected override checkCriteriaAndStretch(...args: StretchArgs) {
		return observeStretch(this.watch, args, () => super.checkCriteriaAndStretch(...args));
	}
}

function decoder(options: PlaybackOptions, onDecode: (seq: number, priority: number) => void) {
	const random = rng(11);
	let noiseLevel = 0;
	const noise = (out: Int16Array, samples: number) => {
		const a = noiseLevel * Math.sqrt(3);
		for (let i = 0; i < samples; i++) {
			out[i] = Math.round((random() * 2 - 1) * a);
		}
	};
	const dtxFrame = (level: number, timestamp: number, seq: number): ParseResult => ({
		timestamp,
		priority: 0,
		frame: {
			duration: PACKET_SAMPLES,
			isDtxPacket: !options.dtxAsSpeech,
			decode(out) {
				noiseLevel = level;
				noise(out, PACKET_SAMPLES);
				onDecode(seq, 0);
				return { numDecodedSamples: PACKET_SAMPLES, speechType: options.dtxAsSpeech ? "speech" : "comfortNoise" };
			},
		},
	});
	const frame = (pcm: Int16Array, timestamp: number, priority: number, seq: number): ParseResult => ({
		timestamp,
		priority,
		frame: {
			duration: PACKET_SAMPLES,
			isDtxPacket: false,
			decode(out) {
				out.set(pcm);
				onDecode(seq, priority);
				return { numDecodedSamples: pcm.length, speechType: "speech" };
			},
		},
	});
	const d: AudioDecoder<Payload> = {
		sampleRateHz: RATE,
		channels: 1,
		parsePayload(payload, timestamp) {
			if (payload.dtx !== undefined) {
				return [dtxFrame(payload.dtx, timestamp, payload.seq)];
			}
			const frames = [frame(payload.pcm, timestamp, 0, payload.seq)];
			payload.copies?.forEach((copy, i) => {
				frames.push(frame(copy, timestamp - (i + 1) * PACKET_SAMPLES, i + 1, payload.seq - i - 1));
			});
			return frames;
		},
		reset() {},
	};
	if (options.silentPlc) {
		d.generatePlc = (samples) => new Int16Array(samples);
	}
	if (options.dtx && !options.dtxAsSpeech) {
		d.decodeWithoutPacket = (out) => {
			noise(out, TICK_SAMPLES);
			return { numDecodedSamples: TICK_SAMPLES, speechType: "comfortNoise" };
		};
	}
	return d;
}

export function playNetEq(source: Float32Array, arrivals: Arrival[], options: PlaybackOptions = {}) {
	const pcm = options.packets ?? packetize(source);
	const kinds = options.dtx?.kinds;
	const kindOf = (seq: number) => kinds?.[seq] ?? "speech";
	const order = inArrivalOrder(arrivals).filter((a) => kindOf(a.seq) !== "unsent");
	const numbers = [];
	for (let i = 0, n = 0; i < arrivals.length; i++) {
		numbers.push(n);
		n += kindOf(i) === "unsent" ? 0 : 1;
	}
	const watch = options.watch ?? true;
	const copies = options.copies ?? (options.fec ? 1 : 0);
	const firstNumber = options.firstSequenceNumber ?? 0;
	let tick = 0;

	const packets: PacketTrace[] = arrivals.map((a) => ({
		seq: a.seq,
		sent: a.sent,
		arrival: a.arrival,
		kind: kindOf(a.seq),
		insertTick: undefined,
		decodeTick: undefined,
		recovered: false,
	}));
	let quietFrom: { tick: number; timestamp: number } | undefined;
	const onDecode = (seq: number, priority: number) => {
		const p = packets[seq];
		if (p && p.decodeTick === undefined) {
			p.decodeTick = tick;
			p.recovered = priority > 0;
			if (priority > 0) {
				p.carrier = seq + priority;
			}
		}
		if (p?.kind === "dtx") {
			quietFrom = { tick, timestamp: seq * PACKET_SAMPLES };
		}
	};

	const delays: DelayUpdate[] = [];
	const stretches: (StretchObservation & { kind: StretchKind; tick: number })[] = [];
	let logic: WatchedDecisionLogic | undefined;
	let status: NetEqStatus | undefined;
	const neteqOptions: NetEqOptions = {
		noTimeStretching: options.noTimeStretching ?? false,
		enableFastAccelerate: options.fastAccelerate ?? false,
		minDelayMs: options.minDelayMs ?? 0,
		maxDelayMs: options.maxDelayMs ?? 0,
	};
	if (options.delayManager) {
		neteqOptions.delayManager = options.delayManager;
	}
	if (watch) {
		neteqOptions.controller = (config, delayManager) => {
			logic = new WatchedDecisionLogic(
				{
					clock: config.clock,
					allowTimeStretching: config.allowTimeStretching,
					enableRtxHandling: config.enableRtxHandling,
					maxPacketsInBuffer: config.maxPacketsInBuffer,
					baseMinDelayMs: config.baseMinDelayMs,
				},
				{ delayManager: new WatchedDelayManager(config.clock, delayManager, delays) },
			);
			logic.watch = (seen) => {
				status = seen;
			};
			return logic;
		};
		const note =
			(kind: StretchKind): Observer =>
			(found) =>
				stretches.push({ tick, kind, ...found });
		neteqOptions.accelerate = (fs, channels, noise) => {
			const a = new WatchedAccelerate(fs, channels, noise);
			a.watch = note("accelerate");
			return a;
		};
		neteqOptions.preemptiveExpand = (fs, channels, noise, overlap) => {
			const p = new WatchedPreemptiveExpand(fs, channels, noise, overlap);
			p.watch = note("preemptiveExpand");
			return p;
		};
	}
	const neteq = new NetEq<Payload>(neteqOptions);
	neteq.registerPayloadType(PAYLOAD_TYPE, { sampleRateHz: RATE, create: () => decoder(options, onDecode) });

	const maxTicks = Math.ceil(((order.at(-1)?.arrival ?? 0) + arrivals.length * PACKET_MS) / TICK_MS) + 200;
	const out = new Float32Array(maxTicks * TICK_SAMPLES);
	const ops: NetEqOperation[] = [];
	const speech: OutputSpeechType[] = [];
	const timestamps = [];
	const target = [];
	const level = [];
	const playout = [];
	const maxDelay = [];
	const from = [];
	const waiting = [];
	const decoded = [];
	const frame = createAudioFrame();

	let next = 0;
	let firstTick = -1;
	let endTick = -1;
	let before: NetEqLifetimeStatistics | undefined;
	let lifetime = { ...neteq.lifetimeStatistics };
	let previous = lifetime;
	for (tick = 0; tick < maxTicks; tick++) {
		while (next < order.length && order[next].arrival <= tick * TICK_MS) {
			const { seq } = order[next++];
			const p = packets[seq];
			const payload = {
				seq,
				pcm: pcm[seq],
				copies: copies > 0 ? pcm.slice(Math.max(0, seq - copies), seq).reverse() : undefined,
				dtx: p.kind === "dtx" ? options.dtx?.levels[seq] : undefined,
			};
			neteq.insertPacket(
				{
					payloadType: PAYLOAD_TYPE,
					sequenceNumber: (firstNumber + numbers[seq]) & 0xffff,
					timestamp: seq * PACKET_SAMPLES,
				},
				payload,
			);
			p.insertTick = tick;
			if (firstTick < 0) {
				firstTick = tick;
				before = { ...neteq.lifetimeStatistics };
			}
		}
		neteq.getAudio(frame);
		previous = lifetime;
		lifetime = { ...neteq.lifetimeStatistics };
		for (let i = 0; i < TICK_SAMPLES; i++) {
			out[tick * TICK_SAMPLES + i] = frame.data[i] / 32768;
		}
		ops.push(neteq.lastOperation);
		speech.push(frame.speechType);
		timestamps.push(frame.timestamp | 0);
		target.push(neteq.targetDelayMs);
		level.push(neteq.filteredCurrentDelayMs);
		if (logic) {
			playout.push(firstTick < 0 ? 0 : logic.playoutDelayMs(frame.timestamp >>> 0));
			maxDelay.push(logic.maxDelayMs);
			from.push(status ? (status.targetTimestamp - status.syncBufferSamples) | 0 : 0);
			waiting.push(status?.packetBufferInfo.numPackets ?? 0);
			decoded.push(status?.syncBufferSamples ?? 0);
		}
		const played = (frame.timestamp | 0) + TICK_SAMPLES;
		const arrived =
			next >= order.length ||
			(options.endWithAudio === true && order.slice(next).every((a) => (a.seq + 1) * PACKET_SAMPLES <= played));
		if (arrived && firstTick >= 0) {
			const waiting = packets.some(
				(p) =>
					p.insertTick !== undefined && p.decodeTick === undefined && (p.seq + 1) * PACKET_SAMPLES > frame.timestamp,
			);
			const concealing = neteq.lastOperation === "expand" || frame.speechType === "codecPlc";
			if (!waiting && concealing && (!kinds || played >= pcm.length * PACKET_SAMPLES)) {
				endTick = tick;
				lifetime = previous;
				break;
			}
			if (
				!waiting &&
				frame.speechType === "cng" &&
				quietFrom &&
				(tick + 1 - quietFrom.tick) * TICK_SAMPLES >= pcm.length * PACKET_SAMPLES - quietFrom.timestamp
			) {
				endTick = tick + 1;
				break;
			}
		}
	}
	if (endTick < 0) {
		endTick = ops.length;
	}
	const cut = <T>(list: T[]) => list.slice(0, endTick);
	const during = { ...lifetime };
	for (const key of Object.keys(lifetime) as (keyof NetEqLifetimeStatistics)[]) {
		during[key] = lifetime[key] - (before?.[key] ?? 0);
	}
	const opAt = (i: number) =>
		speech[i] === "codecPlc"
			? "codecPlc"
			: speech[i] === "cng"
				? "cng"
				: ops[i] === "fastAccelerate"
					? "accelerate"
					: ops[i];
	const shown = [];
	for (let i = 0; i < endTick; i++) {
		shown.push(i < firstTick ? "idle" : opAt(i));
	}
	return {
		out: out.subarray(0, endTick * TICK_SAMPLES),
		ticks: endTick,
		firstTick,
		ops: shown,
		rawOps: cut(ops),
		speech: cut(speech),
		timestamps: cut(timestamps),
		target: cut(target),
		level: cut(level),
		playout: cut(playout),
		maxDelay: cut(maxDelay),
		from: cut(from),
		waiting: cut(waiting),
		decoded: cut(decoded),
		packets,
		delays,
		stretches,
		stats: during,
		operations: { ...neteq.operationsAndState },
		lost: packets.filter((p) => p.kind !== "unsent" && p.arrival === undefined).length,
		resent: arrivals.filter((a) => a.resent && packets[a.seq].decodeTick !== undefined).length,
		sent: packets.filter((p) => p.kind !== "unsent").length,
		recovered: packets.filter((p) => p.recovered).length,
		late: packets.filter((p) => p.insertTick !== undefined && p.decodeTick === undefined).length,
	};
}

export interface Piece {
	from: number;
	to: number;
	seq?: number;
	op: string;
	copy: boolean;
}

const MADE = new Set(["expand", "codecPlc", "cng"]);
const PER_MS = RATE / 1000;

export function timeline(run: NetEqRun): Piece[] {
	const pieces: Piece[] = [];
	const add = (piece: Piece) => {
		const last = pieces.at(-1);
		if (piece.to - piece.from < 1e-6) {
			return;
		}
		if (last?.seq !== undefined && piece.seq === last.seq - 1 && Math.abs(last.to - piece.from) < 1e-6) {
			piece.seq = last.seq;
		}
		if (last && last.seq === piece.seq && last.op === piece.op && Math.abs(last.to - piece.from) < 1e-6) {
			last.to = piece.to;
		} else {
			pieces.push(piece);
		}
	};
	const real = (p0: number, p1: number, at: number, length = (p1 - p0) / PER_MS) => {
		for (let p = Math.max(0, p0); p < p1; ) {
			const seq = Math.floor(p / PACKET_SAMPLES);
			const end = Math.min(p1, (seq + 1) * PACKET_SAMPLES);
			add({
				from: at + ((p - p0) / (p1 - p0)) * length,
				to: at + ((end - p0) / (p1 - p0)) * length,
				seq,
				op: "normal",
				copy: run.packets[seq]?.recovered === true,
			});
			p = end;
		}
	};
	for (let t = Math.max(0, run.firstTick); t < run.ticks; t++) {
		const op = run.ops[t];
		const start = t * TICK_MS;
		const afterMade = t > 0 && MADE.has(run.ops[t - 1]);
		if (MADE.has(op)) {
			const left = afterMade ? 0 : Math.max(0, Math.min(TICK_SAMPLES, run.decoded[t]));
			real(run.from[t], run.from[t] + left, start);
			add({ from: start + left / PER_MS, to: start + TICK_MS, op, copy: false });
		} else if (afterMade) {
			const packet = run.packets.find((p) => p.decodeTick === t);
			const next = t + 1 < run.ticks ? run.from[t + 1] : run.from[t] + TICK_SAMPLES;
			const first = packet ? packet.seq * PACKET_SAMPLES : next - TICK_SAMPLES;
			const length = Math.max(0, Math.min(TICK_SAMPLES, next - first));
			const lead = (TICK_SAMPLES - length) / PER_MS;
			add({ from: start, to: start + lead, op: run.ops[t - 1], copy: false });
			real(next - length, next, start + lead);
		} else {
			const next = t + 1 < run.ticks ? run.from[t + 1] - run.from[t] : TICK_SAMPLES;
			const length = next > 0 && next <= 3 * TICK_SAMPLES ? next : TICK_SAMPLES;
			real(run.from[t], run.from[t] + length, start, TICK_MS);
		}
	}
	return pieces;
}

export const madeUp = (pieces: Piece[], from: number, to: number) =>
	pieces
		.filter((p) => p.seq === undefined)
		.reduce((sum, p) => sum + Math.max(0, Math.min(to, p.to) - Math.max(from, p.from)), 0);

export function mostOf(pieces: Piece[], tick: number) {
	const from = tick * TICK_MS;
	let best: Piece | undefined;
	let most = 0;
	for (const p of pieces) {
		const overlap = Math.min(from + TICK_MS, p.to) - Math.max(from, p.from);
		if (overlap > most) {
			most = overlap;
			best = p;
		}
	}
	return best;
}

export function delayStudy(seconds: number, net: Network, seed = 3, overrides: Partial<DelayManagerConfig> = {}) {
	const count = Math.floor((seconds * 1000) / PACKET_MS);
	const order = inArrivalOrder(network(count, net, seed));
	let now = 0;
	const clock = { now: () => now };
	const log: DelayUpdate[] = [];
	const logic = new DecisionLogic({ clock }, { delayManager: new WatchedDelayManager(clock, overrides, log) });
	for (const a of order) {
		now = Math.floor(a.arrival / TICK_MS) * TICK_MS;
		const before = log.length;
		logic.arrived(a.seq * PACKET_SAMPLES, PACKET_SAMPLES);
		if (log.length > before) {
			log[log.length - 1].sent = a.sent;
		}
	}
	return log;
}

export function lateness(transitMs: number[]) {
	let now = 0;
	const clock = { now: () => now };
	const log: DelayUpdate[] = [];
	const logic = new DecisionLogic({ clock }, { delayManager: new WatchedDelayManager(clock, {}, log) });
	const order = transitMs
		.map((transit, seq) => ({ seq, arrival: seq * PACKET_MS + transit }))
		.sort((a, b) => a.arrival - b.arrival || a.seq - b.seq);
	const found = transitMs.map(() => ({ late: 0, reordered: false }));
	for (const { seq, arrival } of order) {
		now = arrival;
		const late = logic.arrived(seq * PACKET_SAMPLES, PACKET_SAMPLES);
		found[seq] = { late: late ?? 0, reordered: log.at(-1)?.reordered === true && late !== undefined };
	}
	return found;
}

export function targetModel(overrides: Partial<DelayManagerConfig> = {}) {
	const clock = { now: () => 0 };
	const config = { ...overrides, resampleIntervalMs: undefined, useReorderOptimizer: false };
	const manager = new DelayManager(clock, config);
	const mirror = new HistogramMirror(clock, { ...DELAY_MANAGER_DEFAULTS, ...config });
	let count = 0;
	return {
		add(lateMs: number) {
			manager.update(lateMs, false);
			mirror.update(lateMs);
			count++;
		},
		get count() {
			return count;
		},
		get targetMs() {
			return manager.targetDelayMs;
		},
		get mirroredMs() {
			return mirror.optimalDelayMs ?? 80;
		},
		get buckets() {
			return mirror.snapshot();
		},
		get nextWeight() {
			const steady = 1 - (overrides.forgetFactor ?? DELAY_MANAGER_DEFAULTS.forgetFactor);
			const start = overrides.startForgetWeight ?? DELAY_MANAGER_DEFAULTS.startForgetWeight;
			return start === undefined ? steady : Math.max(steady, Math.min(1, start / (count + 1)));
		},
	};
}

type StretchOutput = StretchResult & { output: Int16Array };
export function stretch(
	kind: StretchKind,
	pcm: Int16Array,
	fast = false,
): StretchOutput | (StretchOutput & StretchObservation) {
	const noise = new BackgroundNoise(1);
	const trace: { observation?: StretchObservation } = {};
	const output = new AudioMultiVector(1);
	let result: StretchResult;
	if (kind === "accelerate") {
		const accelerate = new WatchedAccelerate(RATE, 1, noise);
		accelerate.watch = (f) => {
			trace.observation = f;
		};
		result = accelerate.process(pcm, pcm.length, fast, output);
	} else {
		const expand = new WatchedPreemptiveExpand(RATE, 1, noise, (5 * RATE) / 8000);
		expand.watch = (f) => {
			trace.observation = f;
		};
		result = expand.process(pcm, pcm.length, 0, output);
	}
	const audio = { ...result, output: readAll(output) };
	return trace.observation ? { ...trace.observation, ...audio } : audio;
}

export const NETWORKS: Record<string, { label: string; net: Network<number> & { base: number; jitter: number } }> = {
	clean: { label: "A good network", net: { base: 30, jitter: 2 } },
	jitter: { label: "Jitter", net: { base: 30, jitter: 18 } },
	loss: { label: "Packet loss", net: { base: 30, jitter: 3, loss: 0.08 } },
	reorder: { label: "Reordering", net: { base: 30, jitter: 3, reorder: 0.1 } },
	outage: { label: "A 200 ms outage", net: { base: 30, jitter: 3, outages: [[3600, 3800]] } },
	stall: { label: "A 300 ms stall", net: { base: 30, jitter: 3, stalls: [[3300, 3600]] } },
	wifi: {
		label: "Bad Wi-Fi",
		net: { base: 40, jitter: 14, loss: 0.04, reorder: 0.03, outages: [[7000, 7120]], stalls: [[3700, 3920]] },
	},
};
