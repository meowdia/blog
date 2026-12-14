// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/decoder_database.cc in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19, for audio codecs only.

import type { AudioDecoder } from "./audio-decoder.ts";

export interface DecoderSpec<P> {
	sampleRateHz: number;
	create(): AudioDecoder<P>;
}

export class DecoderInfo<P> {
	readonly spec: DecoderSpec<P>;
	#decoder: AudioDecoder<P> | undefined;

	constructor(spec: DecoderSpec<P>) {
		this.spec = spec;
	}

	get sampleRateHz() {
		return this.spec.sampleRateHz;
	}

	get decoder() {
		this.#decoder ??= this.spec.create();
		return this.#decoder;
	}

	dropDecoder() {
		this.#decoder = void 0;
	}

	get isComfortNoise() {
		return false;
	}

	get isDtmf() {
		return false;
	}

	get isRed() {
		return false;
	}
}

export class DecoderDatabase<P> {
	#decoders = new Map<number, DecoderInfo<P>>();
	#activeDecoderType = -1;

	registerPayload(payloadType: number, spec: DecoderSpec<P>) {
		if (!Number.isInteger(payloadType) || payloadType < 0 || payloadType > 0x7f) {
			return false;
		}
		if (this.#decoders.has(payloadType)) {
			return false;
		}
		this.#decoders.set(payloadType, new DecoderInfo(spec));
		return true;
	}

	remove(payloadType: number) {
		if (!this.#decoders.delete(payloadType)) {
			return false;
		}
		if (this.#activeDecoderType === payloadType) {
			this.#activeDecoderType = -1;
		}
		return true;
	}

	removeAll() {
		this.#decoders.clear();
		this.#activeDecoderType = -1;
	}

	getDecoderInfo(payloadType: number) {
		return this.#decoders.get(payloadType);
	}

	getDecoder(payloadType: number) {
		return this.#decoders.get(payloadType)?.decoder;
	}

	isComfortNoise(payloadType: number) {
		return this.#decoders.get(payloadType)?.isComfortNoise ?? false;
	}

	isDtmf(payloadType: number) {
		return this.#decoders.get(payloadType)?.isDtmf ?? false;
	}

	isRed(payloadType: number) {
		return this.#decoders.get(payloadType)?.isRed ?? false;
	}

	setActiveDecoder(payloadType: number): boolean | undefined {
		if (!this.#decoders.has(payloadType)) {
			return void 0;
		}
		let changed = false;
		if (this.#activeDecoderType < 0) {
			changed = true;
		} else if (this.#activeDecoderType !== payloadType) {
			this.#decoders.get(this.#activeDecoderType)?.dropDecoder();
			changed = true;
		}
		this.#activeDecoderType = payloadType;
		return changed;
	}

	get activeDecoder() {
		return this.#activeDecoderType < 0 ? void 0 : this.getDecoder(this.#activeDecoderType);
	}
}
