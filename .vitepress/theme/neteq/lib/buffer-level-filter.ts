// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/buffer_level_filter.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

const INT32_MAX = 2 ** 31 - 1;
const INT32_MIN = -(2 ** 31);

const saturateInt32 = (value: number) => Math.min(INT32_MAX, Math.max(INT32_MIN, value));

export class BufferLevelFilter {
	#levelFactor = 253;
	#filteredCurrentLevel = 0;

	constructor() {
		this.reset();
	}

	reset() {
		this.#filteredCurrentLevel = 0;
		this.#levelFactor = 253;
	}

	update(bufferSizeSamples: number, timeStretchedSamples: number) {
		const filteredCurrentLevel =
			Math.floor((this.#levelFactor * this.#filteredCurrentLevel) / 256) +
			(256 - this.#levelFactor) * bufferSizeSamples;
		this.#filteredCurrentLevel = saturateInt32(Math.max(0, filteredCurrentLevel - (timeStretchedSamples | 0) * 256));
	}

	setFilteredBufferLevel(bufferSizeSamples: number) {
		this.#filteredCurrentLevel = saturateInt32((bufferSizeSamples | 0) * 256);
	}

	setTargetBufferLevel(targetBufferLevelMs: number) {
		if (targetBufferLevelMs <= 20) {
			this.#levelFactor = 251;
		} else if (targetBufferLevelMs <= 60) {
			this.#levelFactor = 252;
		} else if (targetBufferLevelMs <= 140) {
			this.#levelFactor = 253;
		} else {
			this.#levelFactor = 254;
		}
	}

	get filteredCurrentLevel() {
		return Math.floor((this.#filteredCurrentLevel + 128) / 256);
	}
}
