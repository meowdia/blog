// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/normal.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import type { Expand } from "./expand.ts";
import type { Mode } from "./neteq-controller.ts";
import { divW32W16, dotProductWithScale, maxAbsValueW16, normW32, shiftW32, sqrtFloor } from "./spl.ts";
import type { StatisticsCalculator } from "./statistics-calculator.ts";

const w16 = (x: number) => (x << 16) >> 16;

function crossfade(from: AudioVector, to: AudioVector, winLength: number) {
	const winLengthClamped = Math.min(winLength, from.size, to.size);
	if (winLengthClamped === 0) {
		return;
	}
	const winSlopeQ14 = w16(Math.trunc((1 << 14) / w16(winLengthClamped)));
	let winUpQ14 = 0;
	for (let i = 0; i < winLengthClamped; i++) {
		winUpQ14 = w16(winUpQ14 + winSlopeQ14);
		to.set(i, (winUpQ14 * to.get(i) + ((1 << 14) - winUpQ14) * from.get(i) + (1 << 13)) >> 14);
	}
}

export class Normal {
	private readonly fsHz: number;
	private readonly backgroundNoise: BackgroundNoise;
	private readonly expand: Expand;
	private readonly samplesPerMs: number;
	private readonly statistics: StatisticsCalculator;

	constructor(fsHz: number, backgroundNoise: BackgroundNoise, expand: Expand, statistics: StatisticsCalculator) {
		if (!Number.isInteger(fsHz / 1000)) {
			throw new RangeError(`${fsHz} Hz is not a whole number of kHz`);
		}
		this.fsHz = fsHz;
		this.backgroundNoise = backgroundNoise;
		this.expand = expand;
		this.samplesPerMs = fsHz / 1000;
		this.statistics = statistics;
	}

	process(input: Int16Array, length: number, lastMode: Mode, output: AudioMultiVector): number {
		if (length === 0) {
			output.clear();
			return length;
		}

		if (length % output.channels !== 0) {
			output.clear();
			return 0;
		}
		output.pushBackInterleaved(input.subarray(0, length));

		const fsMult = Math.trunc(this.fsHz / 8000);
		const fsShift = 30 - normW32(fsMult);

		if (lastMode === "codecPlc") {
			this.statistics.endExpandEvent(this.fsHz);
		}

		if (lastMode === "expand") {
			this.expand.setParametersForNormalAfterExpand();

			const expanded = new AudioMultiVector(output.channels);
			this.expand.process(expanded);
			this.expand.reset();

			const lengthPerChannel = Math.trunc(length / output.channels);
			const signal = new Int16Array(lengthPerChannel);
			for (let channelIx = 0; channelIx < output.channels; ++channelIx) {
				const channel = output.channel(channelIx);
				let muteFactor = this.expand.muteFactor(channelIx);

				channel.copyTo(lengthPerChannel, 0, signal);

				const decodedMax = maxAbsValueW16(signal, lengthPerChannel);
				const energyLength = Math.min(fsMult * 64, lengthPerChannel);
				let scaling = 6 + fsShift - normW32(decodedMax * decodedMax);
				scaling = Math.max(scaling, 0);
				let energy = dotProductWithScale(signal, signal, energyLength, scaling);
				const scaledEnergyLength = energyLength >> scaling;
				if (scaledEnergyLength > 0) {
					energy = Math.trunc(energy / scaledEnergyLength);
				} else {
					energy = 0;
				}

				let localMuteFactor = 16384;
				if (energy !== 0 && energy > this.backgroundNoise.energy(channelIx)) {
					scaling = normW32(energy) - 16;
					const bgnEnergy = shiftW32(this.backgroundNoise.energy(channelIx), scaling + 14);
					const energyScaled = w16(shiftW32(energy, scaling));
					const ratio = divW32W16(bgnEnergy, energyScaled);
					localMuteFactor = Math.min(localMuteFactor, sqrtFloor(ratio << 14));
				}
				muteFactor = Math.max(muteFactor, w16(localMuteFactor));

				const backToFullscaleInc = Math.trunc((16384 - muteFactor) / lengthPerChannel);
				const increment = Math.max(Math.trunc(64 / fsMult), backToFullscaleInc);
				for (let i = 0; i < lengthPerChannel; i++) {
					const scaledSignal = channel.get(i) * muteFactor;
					channel.set(i, (scaledSignal + 8192) >> 14);
					muteFactor = w16(Math.min(muteFactor + increment, 16384));
				}

				crossfade(expanded.channel(channelIx), channel, this.samplesPerMs);
			}
		} else if (lastMode === "rfc3389Cng") {
			const cngLength = 48;
			const cngOutput = new Int16Array(cngLength);
			output.channel(0).copyTo(fsMult * 8, 0, cngOutput);
			const tempVector = new AudioVector(cngLength);
			tempVector.overwriteAt(cngOutput, cngLength, 0);
			crossfade(tempVector, output.channel(0), this.samplesPerMs);
		}

		return length;
	}
}
