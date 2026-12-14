// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2019 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/histogram.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

const Q15 = 1 << 15;
const Q30 = 1 << 30;

export class Histogram {
	#buckets: number[];
	#forgetFactor = 0;
	#baseForgetFactor: number;
	#addCount = 0;
	#startForgetWeight: number | undefined;

	constructor(buckets: number, forgetFactor: number, startForgetWeight?: number) {
		this.#buckets = new Array<number>(buckets).fill(0);
		this.#baseForgetFactor = forgetFactor;
		this.#startForgetWeight = startForgetWeight;
	}

	get buckets(): readonly number[] {
		return this.#buckets;
	}

	get forgetFactor() {
		return this.#forgetFactor;
	}

	get numBuckets() {
		return this.#buckets.length;
	}

	reset() {
		let probability = 0x4002;
		for (let i = 0; i < this.#buckets.length; i++) {
			probability >>= 1;
			this.#buckets[i] = probability * 65536;
		}
		this.#forgetFactor = 0;
		this.#addCount = 0;
	}

	add(value: number) {
		let sum = 0;
		for (let i = 0; i < this.#buckets.length; i++) {
			const bucket = Math.floor(((this.#buckets[i] ?? 0) * this.#forgetFactor) / Q15);
			this.#buckets[i] = bucket;
			sum += bucket;
		}
		this.#buckets[value] = (this.#buckets[value] ?? 0) + (Q15 - this.#forgetFactor) * Q15;
		sum += (Q15 - this.#forgetFactor) * Q15;

		sum -= Q30;
		if (sum !== 0) {
			const sign = sum > 0 ? -1 : 1;
			for (let i = 0; i < this.#buckets.length; i++) {
				const bucket = this.#buckets[i] ?? 0;
				const correction = sign * Math.min(Math.abs(sum), bucket >> 4);
				this.#buckets[i] = bucket + correction;
				sum += correction;
				if (sum === 0) {
					break;
				}
			}
		}

		this.#addCount++;
		if (this.#startForgetWeight !== void 0) {
			if (this.#forgetFactor !== this.#baseForgetFactor) {
				const factor = Math.trunc(Q15 * (1 - this.#startForgetWeight / (this.#addCount + 1)));
				this.#forgetFactor = Math.max(0, Math.min(this.#baseForgetFactor, factor));
			}
		} else {
			this.#forgetFactor += (this.#baseForgetFactor - this.#forgetFactor + 3) >> 2;
		}
	}

	quantile(probability: number) {
		const inverse = Q30 - probability;
		let index = 0;
		let sum = Q30 - (this.#buckets[0] ?? 0);
		while (sum > inverse && index < this.#buckets.length - 1) {
			index++;
			sum -= this.#buckets[index] ?? 0;
		}
		return index;
	}
}
