// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/delay_manager.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { Clock } from "./clock.ts";
import { parseStructParameters } from "./field-trial.ts";
import { ReorderOptimizer } from "./reorder-optimizer.ts";
import { UnderrunOptimizer } from "./underrun-optimizer.ts";

const Q15 = 1 << 15;
const Q30 = 1 << 30;

export interface DelayManagerConfig {
	quantile: number;
	forgetFactor: number;
	startForgetWeight: number | undefined;
	resampleIntervalMs: number | undefined;
	useReorderOptimizer: boolean;
	reorderForgetFactor: number;
	msPerLossPercent: number;
}

export const DELAY_MANAGER_DEFAULTS: DelayManagerConfig = {
	quantile: 0.95,
	forgetFactor: 0.983,
	startForgetWeight: 2,
	resampleIntervalMs: 500,
	useReorderOptimizer: true,
	reorderForgetFactor: 0.9993,
	msPerLossPercent: 20,
};

export function parseDelayManagerConfig(trial: string): DelayManagerConfig {
	return parseStructParameters(
		trial,
		{
			quantile: ["quantile", "double"],
			forgetFactor: ["forget_factor", "double"],
			startForgetWeight: ["start_forget_weight", "optionalDouble"],
			resampleIntervalMs: ["resample_interval_ms", "optionalInt"],
			useReorderOptimizer: ["use_reorder_optimizer", "bool"],
			reorderForgetFactor: ["reorder_forget_factor", "double"],
			msPerLossPercent: ["ms_per_loss_percent", "int"],
		},
		{ ...DELAY_MANAGER_DEFAULTS },
	);
}

const START_DELAY_MS = 80;

export class DelayManager {
	#underrunOptimizer: UnderrunOptimizer;
	#reorderOptimizer: ReorderOptimizer | undefined;
	#targetLevelMs = START_DELAY_MS;

	constructor(clock: Clock, overrides: Partial<DelayManagerConfig> = {}) {
		const config = { ...DELAY_MANAGER_DEFAULTS, ...overrides };
		this.#underrunOptimizer = new UnderrunOptimizer(
			clock,
			Math.trunc(Q30 * config.quantile),
			Math.trunc(Q15 * config.forgetFactor),
			config.startForgetWeight,
			config.resampleIntervalMs,
		);
		if (config.useReorderOptimizer) {
			this.#reorderOptimizer = new ReorderOptimizer(
				Math.trunc(Q15 * config.reorderForgetFactor),
				config.msPerLossPercent,
				config.startForgetWeight,
			);
		}
	}

	get targetDelayMs() {
		return this.#targetLevelMs;
	}

	update(arrivalDelayMs: number, reordered: boolean) {
		if (!this.#reorderOptimizer || !reordered) {
			this.#underrunOptimizer.update(arrivalDelayMs);
		}
		this.#targetLevelMs = this.#underrunOptimizer.optimalDelayMs ?? START_DELAY_MS;
		if (this.#reorderOptimizer) {
			this.#reorderOptimizer.update(arrivalDelayMs, reordered, this.#targetLevelMs);
			this.#targetLevelMs = Math.max(this.#targetLevelMs, this.#reorderOptimizer.optimalDelayMs ?? 0);
		}
	}

	reset() {
		this.#underrunOptimizer.reset();
		this.#targetLevelMs = START_DELAY_MS;
		this.#reorderOptimizer?.reset();
	}
}
