// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2021 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/underrun_optimizer.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { Clock } from "./clock.ts";
import { Histogram } from "./histogram.ts";

export const DELAY_BUCKETS = 100;
export const BUCKET_SIZE_MS = 20;

export class UnderrunOptimizer {
	#clock: Clock;
	#histogram: Histogram;
	#quantile: number;
	#resampleIntervalMs: number | undefined;
	#resampleStart: number | undefined;
	#maxDelayInIntervalMs = 0;
	#optimalDelayMs: number | undefined;

	constructor(
		clock: Clock,
		quantile: number,
		forgetFactor: number,
		startForgetWeight?: number,
		resampleIntervalMs?: number,
	) {
		this.#clock = clock;
		this.#histogram = new Histogram(DELAY_BUCKETS, forgetFactor, startForgetWeight);
		this.#quantile = quantile;
		this.#resampleIntervalMs = resampleIntervalMs;
		this.reset();
	}

	get optimalDelayMs() {
		return this.#optimalDelayMs;
	}

	update(relativeDelayMs: number) {
		let histogramUpdate: number | undefined;
		if (this.#resampleIntervalMs !== void 0) {
			this.#resampleStart ??= this.#clock.now();
			if (Math.trunc(this.#clock.now() - this.#resampleStart) > this.#resampleIntervalMs) {
				histogramUpdate = this.#maxDelayInIntervalMs;
				this.#resampleStart = this.#clock.now();
				this.#maxDelayInIntervalMs = 0;
			}
			this.#maxDelayInIntervalMs = Math.max(this.#maxDelayInIntervalMs, relativeDelayMs);
		} else {
			histogramUpdate = relativeDelayMs;
		}
		if (histogramUpdate === void 0) {
			return;
		}
		const index = Math.trunc(histogramUpdate / BUCKET_SIZE_MS);
		if (index < this.#histogram.numBuckets) {
			this.#histogram.add(index);
		}
		this.#optimalDelayMs = (1 + this.#histogram.quantile(this.#quantile)) * BUCKET_SIZE_MS;
	}

	reset() {
		this.#histogram.reset();
		this.#resampleStart = void 0;
		this.#maxDelayInIntervalMs = 0;
		this.#optimalDelayMs = void 0;
	}
}
