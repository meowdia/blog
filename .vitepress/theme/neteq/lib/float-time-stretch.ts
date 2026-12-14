// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Floating-point adaptation of modules/audio_coding/neteq/time_stretch.cc, accelerate.cc and
// preemptive_expand.cc in libwebrtc, revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

const RATES: readonly number[] = [8000, 16000, 32000, 48000];
const MATCH = 0.9;
const FAST_MATCH = 0.5;
const QUIET = 600000 / 32768 ** 2;
const OVERLAP_MS = 0.625;
const COARSE_RATE = 4000;
const COARSE_SAMPLES = 110;
const COARSE_WINDOW = 50;

interface Pitch {
	lag: number;
	match: number;
	active: boolean;
}

export class FloatTimeStretch {
	readonly requiredSamples: number;
	readonly #anchor: number;
	readonly #minLag: number;
	readonly #maxLag: number;
	readonly #decimation: number;
	readonly #overlap: number;
	readonly #coarse = new Float32Array(COARSE_SAMPLES);

	constructor(sampleRate: number) {
		if (!RATES.includes(sampleRate)) {
			throw new RangeError(`The sample rate must be one of ${RATES.join(", ")} Hz`);
		}
		const perMs = sampleRate / 1000;
		this.#anchor = 15 * perMs;
		this.#minLag = 2.5 * perMs;
		this.#maxLag = this.#anchor;
		this.#decimation = sampleRate / COARSE_RATE;
		this.#overlap = OVERLAP_MS * perMs;
		this.requiredSamples = 2 * this.#anchor;
	}

	get maxChange() {
		return this.#maxLag;
	}

	accelerate(block: readonly Float32Array[], fast = false) {
		const pitch = this.#measure(block);
		if (!pitch || (pitch.active && pitch.match <= (fast ? FAST_MATCH : MATCH))) {
			return void 0;
		}
		const anchor = this.#anchor;
		const lag = fast ? Math.floor(anchor / pitch.lag) * pitch.lag : pitch.lag;
		return block.map((channel) => {
			const out = new Float32Array(channel.length - lag);
			out.set(channel.subarray(0, anchor - lag));
			for (let i = 0; i < lag; i++) {
				const weight = (i + 1) / (lag + 1);
				const before = channel[anchor - lag + i] ?? 0;
				const after = channel[anchor + i] ?? 0;
				out[anchor - lag + i] = before + (after - before) * weight;
			}
			out.set(channel.subarray(anchor + lag), anchor);
			return out;
		});
	}

	expand(block: readonly Float32Array[], played = 0) {
		const length = block[0]?.length ?? 0;
		if (played >= length - this.#overlap) {
			return void 0;
		}
		const pitch = this.#measure(block);
		if (!pitch) {
			return void 0;
		}
		let { lag } = pitch;
		if (!pitch.active) {
			lag = Math.min(lag, length - played);
		} else if (pitch.match <= MATCH || played > this.#anchor) {
			return void 0;
		}
		const start = Math.max(played, this.#anchor);
		return block.map((channel) => {
			const out = new Float32Array(channel.length + lag);
			out.set(channel.subarray(0, start));
			for (let i = 0; i < lag; i++) {
				const weight = (i + 1) / (lag + 1);
				const after = channel[start + i] ?? 0;
				const before = channel[start - lag + i] ?? 0;
				out[start + i] = after + (before - after) * weight;
			}
			out.set(channel.subarray(start), start + lag);
			return out;
		});
	}

	#measure(block: readonly Float32Array[]): Pitch | undefined {
		const signal = block[0];
		if (!signal || signal.length < this.requiredSamples || block.some((channel) => channel.length !== signal.length)) {
			return void 0;
		}
		const anchor = this.#anchor;
		const near = this.#search(signal);
		let lag = 0;
		let match = Number.NEGATIVE_INFINITY;
		let energy = 0;
		const from = Math.max(this.#minLag, near - this.#decimation);
		const to = Math.min(this.#maxLag, near + this.#decimation);
		for (let candidate = from; candidate <= to; candidate++) {
			let before = 0;
			let after = 0;
			let cross = 0;
			for (let i = 0; i < candidate; i++) {
				const a = signal[anchor - candidate + i] ?? 0;
				const b = signal[anchor + i] ?? 0;
				before += a * a;
				after += b * b;
				cross += a * b;
			}
			const scale = Math.sqrt(before * after);
			const score = scale > 0 ? cross / scale : 0;
			if (score > match) {
				lag = candidate;
				match = score;
				energy = (before + after) / (2 * candidate);
			}
		}
		return { lag, match: Math.max(0, match), active: energy > QUIET };
	}

	#search(signal: Float32Array) {
		const decimation = this.#decimation;
		const coarse = this.#coarse;
		const minLag = this.#minLag / decimation;
		const maxLag = this.#maxLag / decimation;
		for (let i = 0; i < COARSE_SAMPLES; i++) {
			let sum = 0;
			for (let tap = 0; tap < 2 * decimation; tap++) {
				const weight = tap < decimation ? tap + 1 : 2 * decimation - tap;
				sum += weight * (signal[i * decimation + tap] ?? 0);
			}
			coarse[i] = sum;
		}
		let best = maxLag;
		let peak = 0;
		for (let lag = minLag; lag <= maxLag; lag++) {
			let cross = 0;
			let energy = 0;
			for (let i = maxLag; i < maxLag + COARSE_WINDOW; i++) {
				const shifted = coarse[i - lag] ?? 0;
				cross += (coarse[i] ?? 0) * shifted;
				energy += shifted * shifted;
			}
			const score = energy > 0 ? cross / Math.sqrt(energy) : 0;
			if (score > peak) {
				best = lag;
				peak = score;
			}
		}
		return best * decimation;
	}
}
