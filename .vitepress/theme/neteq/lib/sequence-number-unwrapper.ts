// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from api/numerics/sequence_number_unwrapper.h and the parts of
// rtc_base/numerics/sequence_number_util.h and mod_ops.h it uses, in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

function forwardDiff(range: number, a: number, b: number) {
	return a <= b ? b - a : range - (a - b);
}

function aheadOrAt(range: number, a: number, b: number) {
	const maxDist = Math.trunc(range / 2);
	if (range % 2 === 0 && Math.min(forwardDiff(range, a, b), forwardDiff(range, b, a)) === maxDist) {
		return b < a;
	}
	return forwardDiff(range, b, a) <= maxDist;
}

export class SeqNumUnwrapper {
	#range: number;
	#lastUnwrapped = 0;
	#lastValue: number | undefined;

	constructor(range: number) {
		this.#range = range;
	}

	unwrap(value: number) {
		this.#lastUnwrapped =
			this.#lastValue === void 0 ? value : this.#lastUnwrapped + this.#delta(this.#lastValue, value);
		this.#lastValue = value;
		return this.#lastUnwrapped;
	}

	peekUnwrap(value: number) {
		return this.#lastValue === void 0 ? value : this.#lastUnwrapped + this.#delta(this.#lastValue, value);
	}

	reset() {
		this.#lastUnwrapped = 0;
		this.#lastValue = void 0;
	}

	#delta(lastValue: number, newValue: number) {
		const forward = forwardDiff(this.#range, lastValue, newValue);
		return aheadOrAt(this.#range, newValue, lastValue) ? forward : forward - this.#range;
	}
}
