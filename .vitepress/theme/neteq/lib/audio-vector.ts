// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/audio_vector.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

const DEFAULT_INITIAL_SIZE = 10;

export class AudioVector {
	private array: Int16Array;
	private capacity: number;
	private beginIndex: number;
	private endIndex: number;

	constructor(initialSize?: number) {
		const size = initialSize ?? DEFAULT_INITIAL_SIZE;
		this.array = new Int16Array(size + 1);
		this.capacity = size + 1;
		this.beginIndex = 0;
		this.endIndex = this.capacity - 1;
		if (initialSize === undefined) {
			this.clear();
		}
	}

	clear() {
		this.endIndex = this.beginIndex = 0;
	}

	copyTo(copyTo: AudioVector): void;
	copyTo(length: number, position: number, copyTo: Int16Array): void;
	copyTo(position: number, dst: Int16Array): boolean;
	copyTo(a: AudioVector | number, b?: number | Int16Array, c?: Int16Array): boolean | undefined {
		if (a instanceof AudioVector) {
			const size = this.size;
			a.#reserve(size);
			this.#copyToArray(size, 0, a.array);
			a.beginIndex = 0;
			a.endIndex = size;
			return undefined;
		}
		if (c !== undefined) {
			this.#copyToArray(a, b as number, c);
			return undefined;
		}
		return this.#copyToView(a, b as Int16Array);
	}

	#copyToArray(length: number, position: number, copyTo: Int16Array) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size - position);
		const copyIndex = (this.beginIndex + position) % this.capacity;
		const firstChunkLength = Math.min(length, this.capacity - copyIndex);
		copyTo.set(this.array.subarray(copyIndex, copyIndex + firstChunkLength));
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			copyTo.set(this.array.subarray(0, remainingLength), firstChunkLength);
		}
	}

	#copyToView(position: number, dst: Int16Array) {
		if (this.size - position < dst.length) {
			return false;
		}
		const copyIndex = (this.beginIndex + position) % this.capacity;
		const firstChunkLength = Math.min(dst.length, this.capacity - copyIndex);
		dst.set(this.array.subarray(copyIndex, copyIndex + firstChunkLength));
		const remainingLength = dst.length - firstChunkLength;
		if (remainingLength > 0) {
			dst.set(this.array.subarray(0, remainingLength), firstChunkLength);
		}
		return true;
	}

	pushFront(prependThis: AudioVector): void;
	pushFront(prependThis: Int16Array, length: number): void;
	pushFront(prependThis: AudioVector | Int16Array, length?: number) {
		if (!(prependThis instanceof AudioVector)) {
			this.#pushFrontArray(prependThis, length ?? 0);
			return;
		}
		const prependLength = prependThis.size;
		if (prependLength === 0) {
			return;
		}
		this.#reserve(this.size + prependLength);
		const firstChunkLength = Math.min(prependLength, prependThis.capacity - prependThis.beginIndex);
		const remainingLength = prependLength - firstChunkLength;
		if (remainingLength > 0) {
			this.#pushFrontArray(prependThis.array, remainingLength);
		}
		this.#pushFrontArray(prependThis.array.subarray(prependThis.beginIndex), firstChunkLength);
	}

	#pushFrontArray(prependThis: Int16Array, length: number) {
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const firstChunkLength = Math.min(length, this.beginIndex);
		this.array.set(prependThis.subarray(length - firstChunkLength, length), this.beginIndex - firstChunkLength);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.array.set(prependThis.subarray(0, remainingLength), this.capacity - remainingLength);
		}
		this.beginIndex = (this.beginIndex + this.capacity - length) % this.capacity;
	}

	pushBack(appendThis: AudioVector): void;
	pushBack(appendThis: AudioVector, length: number, position: number): void;
	pushBack(appendThis: Int16Array, length: number): void;
	pushBack(appendThis: AudioVector | Int16Array, length?: number, position?: number) {
		if (!(appendThis instanceof AudioVector)) {
			this.#pushBackArray(appendThis, length ?? 0);
			return;
		}
		if (length === undefined) {
			length = appendThis.size;
			position = 0;
		}
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const startIndex = (appendThis.beginIndex + (position ?? 0)) % appendThis.capacity;
		const firstChunkLength = Math.min(length, appendThis.capacity - startIndex);
		this.#pushBackArray(appendThis.array.subarray(startIndex), firstChunkLength);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#pushBackArray(appendThis.array, remainingLength);
		}
	}

	#pushBackArray(appendThis: Int16Array, length: number) {
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const firstChunkLength = Math.min(length, this.capacity - this.endIndex);
		this.array.set(appendThis.subarray(0, firstChunkLength), this.endIndex);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.array.set(appendThis.subarray(firstChunkLength, length), 0);
		}
		this.endIndex = (this.endIndex + length) % this.capacity;
	}

	popFront(length: number) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size);
		this.beginIndex = (this.beginIndex + length) % this.capacity;
	}

	popBack(length: number) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size);
		this.endIndex = (this.endIndex + this.capacity - length) % this.capacity;
	}

	extend(extraLength: number) {
		if (extraLength === 0) {
			return;
		}
		this.#insertZerosByPushBack(extraLength, this.size);
	}

	insertAt(insertThis: Int16Array, length: number, position: number) {
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		if (position <= this.size - position) {
			this.#insertByPushFront(insertThis, length, position);
		} else {
			this.#insertByPushBack(insertThis, length, position);
		}
	}

	insertZerosAt(length: number, position: number) {
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		if (position <= this.size - position) {
			this.#insertZerosByPushFront(length, position);
		} else {
			this.#insertZerosByPushBack(length, position);
		}
	}

	overwriteAt(insertThis: AudioVector | Int16Array, length: number, position: number) {
		if (!(insertThis instanceof AudioVector)) {
			this.#overwriteAtArray(insertThis, length, position);
			return;
		}
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		const newSize = Math.max(this.size, position + length);
		this.#reserve(newSize);
		const firstChunkLength = Math.min(length, insertThis.capacity - insertThis.beginIndex);
		this.#overwriteAtArray(insertThis.array.subarray(insertThis.beginIndex), firstChunkLength, position);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#overwriteAtArray(insertThis.array, remainingLength, position + firstChunkLength);
		}
	}

	#overwriteAtArray(insertThis: Int16Array, length: number, position: number) {
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		const newSize = Math.max(this.size, position + length);
		this.#reserve(newSize);
		const overwriteIndex = (this.beginIndex + position) % this.capacity;
		const firstChunkLength = Math.min(length, this.capacity - overwriteIndex);
		this.array.set(insertThis.subarray(0, firstChunkLength), overwriteIndex);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.array.set(insertThis.subarray(firstChunkLength, length), 0);
		}
		this.endIndex = (this.beginIndex + newSize) % this.capacity;
	}

	crossFade(appendThis: AudioVector, fadeLength: number) {
		fadeLength = Math.min(fadeLength, this.size);
		fadeLength = Math.min(fadeLength, appendThis.size);
		const position = this.size - fadeLength + this.beginIndex;
		const alphaStep = Math.trunc(16384 / (fadeLength + 1));
		let alpha = 16384;
		for (let i = 0; i < fadeLength; ++i) {
			alpha -= alphaStep;
			const index = (position + i) % this.capacity;
			this.array[index] =
				(Math.imul(alpha, this.array[index] ?? 0) + Math.imul(16384 - alpha, appendThis.get(i)) + 8192) >> 14;
		}
		const samplesToPushBack = appendThis.size - fadeLength;
		if (samplesToPushBack > 0) {
			this.pushBack(appendThis, samplesToPushBack, fadeLength);
		}
	}

	get size() {
		return (this.endIndex + this.capacity - this.beginIndex) % this.capacity;
	}

	get empty() {
		return this.beginIndex === this.endIndex;
	}

	get(index: number) {
		let ix = this.beginIndex + index;
		if (ix >= this.capacity) {
			ix -= this.capacity;
		}
		return this.array[ix] ?? 0;
	}

	set(index: number, value: number) {
		let ix = this.beginIndex + index;
		if (ix >= this.capacity) {
			ix -= this.capacity;
		}
		this.array[ix] = value;
	}

	#reserve(n: number) {
		if (this.capacity > n) {
			return;
		}
		const length = this.size;
		const tempArray = new Int16Array(n + 1);
		this.#copyToArray(length, 0, tempArray);
		this.array = tempArray;
		this.beginIndex = 0;
		this.endIndex = length;
		this.capacity = n + 1;
	}

	#insertByPushBack(insertThis: Int16Array, length: number, position: number) {
		const moveChunkLength = this.size - position;
		let tempArray: Int16Array | undefined;
		if (moveChunkLength > 0) {
			tempArray = new Int16Array(moveChunkLength);
			this.#copyToArray(moveChunkLength, position, tempArray);
			this.popBack(moveChunkLength);
		}
		this.#reserve(this.size + length + moveChunkLength);
		this.#pushBackArray(insertThis, length);
		if (tempArray) {
			this.#pushBackArray(tempArray, moveChunkLength);
		}
	}

	#insertByPushFront(insertThis: Int16Array, length: number, position: number) {
		let tempArray: Int16Array | undefined;
		if (position > 0) {
			tempArray = new Int16Array(position);
			this.#copyToArray(position, 0, tempArray);
			this.popFront(position);
		}
		this.#reserve(this.size + length + position);
		this.#pushFrontArray(insertThis, length);
		if (tempArray) {
			this.#pushFrontArray(tempArray, position);
		}
	}

	#insertZerosByPushBack(length: number, position: number) {
		const moveChunkLength = this.size - position;
		let tempArray: Int16Array | undefined;
		if (moveChunkLength > 0) {
			tempArray = new Int16Array(moveChunkLength);
			this.#copyToArray(moveChunkLength, position, tempArray);
			this.popBack(moveChunkLength);
		}
		this.#reserve(this.size + length + moveChunkLength);
		const firstZeroChunkLength = Math.min(length, this.capacity - this.endIndex);
		this.array.fill(0, this.endIndex, this.endIndex + firstZeroChunkLength);
		const remainingZeroLength = length - firstZeroChunkLength;
		if (remainingZeroLength > 0) {
			this.array.fill(0, 0, remainingZeroLength);
		}
		this.endIndex = (this.endIndex + length) % this.capacity;
		if (tempArray) {
			this.#pushBackArray(tempArray, moveChunkLength);
		}
	}

	#insertZerosByPushFront(length: number, position: number) {
		let tempArray: Int16Array | undefined;
		if (position > 0) {
			tempArray = new Int16Array(position);
			this.#copyToArray(position, 0, tempArray);
			this.popFront(position);
		}
		this.#reserve(this.size + length + position);
		const firstZeroChunkLength = Math.min(length, this.beginIndex);
		this.array.fill(0, this.beginIndex - firstZeroChunkLength, this.beginIndex);
		const remainingZeroLength = length - firstZeroChunkLength;
		if (remainingZeroLength > 0) {
			this.array.fill(0, this.capacity - remainingZeroLength, this.capacity);
		}
		this.beginIndex = (this.beginIndex + this.capacity - length) % this.capacity;
		if (tempArray) {
			this.#pushFrontArray(tempArray, position);
		}
	}
}
