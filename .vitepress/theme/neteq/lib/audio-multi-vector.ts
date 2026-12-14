// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/audio_multi_vector.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import { AudioVector } from "./audio-vector.ts";

// kMaxNumberOfAudioChannels, from api/audio/audio_view.h.
export const MAX_NUMBER_OF_AUDIO_CHANNELS = 16;

export class AudioMultiVector {
	protected readonly channelVectors: readonly AudioVector[];

	constructor(n: number, initialSize = 0) {
		if (!(n > 0 && n <= MAX_NUMBER_OF_AUDIO_CHANNELS)) {
			throw new RangeError(`An AudioMultiVector has from 1 to ${MAX_NUMBER_OF_AUDIO_CHANNELS} channels, not ${n}`);
		}
		this.channelVectors = Array.from({ length: n }, () =>
			initialSize ? new AudioVector(initialSize) : new AudioVector(),
		);
	}

	clear() {
		for (const c of this.channelVectors) {
			c.clear();
		}
	}

	zeros(length: number) {
		for (const c of this.channelVectors) {
			c.clear();
			c.extend(length);
		}
	}

	copyTo(copyTo: AudioMultiVector | null | undefined) {
		if (copyTo) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).copyTo(copyTo.channel(i));
			}
		}
	}

	pushBackInterleaved(appendThis: Int16Array) {
		if (appendThis.length === 0) {
			return;
		}
		const channels = this.channels;
		if (channels === 1) {
			this.channel(0).pushBack(appendThis, appendThis.length);
			return;
		}
		const lengthPerChannel = Math.trunc(appendThis.length / channels);
		const tempArray = new Int16Array(lengthPerChannel);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < lengthPerChannel; ++i) {
				tempArray[i] = appendThis[channel + i * channels] ?? 0;
			}
			this.channel(channel).pushBack(tempArray, lengthPerChannel);
		}
	}

	pushBack(appendThis: AudioMultiVector) {
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).pushBack(appendThis.channel(i));
			}
		}
	}

	pushBackFromIndex(appendThis: AudioMultiVector, index: number) {
		index = Math.min(index, appendThis.size - 1);
		const length = appendThis.size - index;
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).pushBack(appendThis.channel(i), length, index);
			}
		}
	}

	popFront(length: number) {
		for (const c of this.channelVectors) {
			c.popFront(length);
		}
	}

	popBack(length: number) {
		for (const c of this.channelVectors) {
			c.popBack(length);
		}
	}

	readInterleaved(length: number, destination: Int16Array) {
		return this.readInterleavedFromIndex(0, length, destination);
	}

	readInterleavedFromIndex(startIndex: number, length: number, destination: Int16Array): number;
	readInterleavedFromIndex(startIndex: number, dst: Int16Array): boolean;
	readInterleavedFromIndex(startIndex: number, b: number | Int16Array, c?: Int16Array): number | boolean {
		if (typeof b !== "number") {
			return this.#readInterleavedToView(startIndex, b);
		}
		const destination = c as Int16Array;
		let length = b;
		let index = 0;
		const size = this.size;
		startIndex = Math.min(startIndex, size);
		if (length + startIndex > size) {
			length = size - startIndex;
		}
		if (this.channels === 1) {
			this.channel(0).copyTo(length, startIndex, destination);
			return length;
		}
		for (let i = 0; i < length; ++i) {
			for (const channel of this.channelVectors) {
				destination[index] = channel.get(i + startIndex);
				++index;
			}
		}
		return index;
	}

	#readInterleavedToView(startIndex: number, dst: Int16Array) {
		const samplesPerChannel = Math.trunc(dst.length / this.channels);
		if (startIndex + samplesPerChannel > this.size) {
			return false;
		}
		if (this.channels === 1) {
			return this.channel(0).copyTo(startIndex, dst);
		}
		let index = 0;
		for (let i = 0; i < samplesPerChannel; ++i) {
			for (const channel of this.channelVectors) {
				dst[index] = channel.get(i + startIndex);
				++index;
			}
		}
		return true;
	}

	readInterleavedFromEnd(length: number, destination: Int16Array) {
		length = Math.min(length, this.size);
		return this.readInterleavedFromIndex(this.size - length, length, destination);
	}

	overwriteAt(insertThis: AudioMultiVector, length: number, position: number) {
		length = Math.min(length, insertThis.size);
		if (this.channels === insertThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).overwriteAt(insertThis.channel(i), length, position);
			}
		}
	}

	crossFade(appendThis: AudioMultiVector, fadeLength: number) {
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).crossFade(appendThis.channel(i), fadeLength);
			}
		}
	}

	get channels() {
		return this.channelVectors.length;
	}

	get size() {
		return this.channel(0).size;
	}

	assertSize(requiredSize: number) {
		if (this.size < requiredSize) {
			const extendLength = requiredSize - this.size;
			for (const c of this.channelVectors) {
				c.extend(extendLength);
			}
		}
	}

	get empty() {
		return this.channel(0).empty;
	}

	copyChannel(fromChannel: number, toChannel: number) {
		this.channel(fromChannel).copyTo(this.channel(toChannel));
	}

	channel(index: number): AudioVector {
		const channel = this.channelVectors[index];
		if (!channel) {
			throw new RangeError(`There is no channel ${index}`);
		}
		return channel;
	}
}
