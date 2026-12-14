// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2021 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/reorder_optimizer.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { Histogram } from "./histogram.ts";
import { BUCKET_SIZE_MS, DELAY_BUCKETS } from "./underrun-optimizer.ts";

const Q30 = 1 << 30;

export class ReorderOptimizer {
	#histogram: Histogram;
	#msPerLossPercent: number;
	#optimalDelayMs: number | undefined;

	constructor(forgetFactor: number, msPerLossPercent: number, startForgetWeight?: number) {
		this.#histogram = new Histogram(DELAY_BUCKETS, forgetFactor, startForgetWeight);
		this.#msPerLossPercent = msPerLossPercent;
		this.reset();
	}

	get optimalDelayMs() {
		return this.#optimalDelayMs;
	}

	update(relativeDelayMs: number, reordered: boolean, baseDelayMs: number) {
		const index = reordered ? Math.trunc(relativeDelayMs / BUCKET_SIZE_MS) : 0;
		if (index < this.#histogram.numBuckets) {
			this.#histogram.add(index);
		}
		this.#optimalDelayMs = (1 + this.#minimizeCost(baseDelayMs)) * BUCKET_SIZE_MS;
	}

	reset() {
		this.#histogram.reset();
		this.#optimalDelayMs = void 0;
	}

	#minimizeCost(baseDelayMs: number) {
		const buckets = this.#histogram.buckets;
		let lossProbability = Q30;
		let minCost = Number.POSITIVE_INFINITY;
		let minBucket = 0;
		for (let i = 0; i < buckets.length; i++) {
			lossProbability -= buckets[i] ?? 0;
			const delayMs = Math.max(0, i * BUCKET_SIZE_MS - baseDelayMs) * Q30;
			const cost = delayMs + 100 * this.#msPerLossPercent * lossProbability;
			if (cost < minCost) {
				minCost = cost;
				minBucket = i;
			}
			if (lossProbability === 0) {
				break;
			}
		}
		return minBucket;
	}
}
