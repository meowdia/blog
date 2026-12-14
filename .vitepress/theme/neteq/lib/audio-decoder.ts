// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Follows api/audio_codecs/audio_decoder.h in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

export type SpeechType = "speech" | "comfortNoise";

export interface DecodeResult {
	numDecodedSamples: number;
	speechType: SpeechType;
}

export interface EncodedAudioFrame {
	readonly duration: number;
	readonly isDtxPacket: boolean;
	decode(decoded: Int16Array): DecodeResult | undefined;
}

export interface ParseResult {
	timestamp: number;
	priority: number;
	frame: EncodedAudioFrame;
}

export interface AudioDecoder<P = Uint8Array> {
	readonly sampleRateHz: number;
	readonly channels: number;
	parsePayload(payload: P, timestamp: number): ParseResult[];
	decodeWithoutPacket?(decoded: Int16Array): DecodeResult | undefined;
	generatePlc?(requestedSamplesPerChannel: number): Int16Array | undefined;
	readonly hasDecodePlc?: boolean;
	decodePlc?(numFrames: number, decoded: Int16Array): number;
	reset(): void;
	errorCode?(): number;
}
