// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/packet.cc and packet.h in libwebrtc, revision
// 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { EncodedAudioFrame } from "./audio-decoder.ts";
import type { Stopwatch } from "./tick-timer.ts";

export interface Priority {
	codecLevel: number;
	redLevel: number;
}

export function priorityLessThan(a: Priority, b: Priority) {
	if (a.codecLevel === b.codecLevel) {
		return a.redLevel < b.redLevel;
	}
	return a.codecLevel < b.codecLevel;
}

export function priorityEquals(a: Priority, b: Priority) {
	return a.codecLevel === b.codecLevel && a.redLevel === b.redLevel;
}

export function priorityNotEquals(a: Priority, b: Priority) {
	return !priorityEquals(a, b);
}

export function priorityGreaterThan(a: Priority, b: Priority) {
	return priorityLessThan(b, a);
}

export function priorityLessThanOrEqual(a: Priority, b: Priority) {
	return !priorityGreaterThan(b, a);
}

export function priorityGreaterThanOrEqual(a: Priority, b: Priority) {
	return !priorityLessThan(b, a);
}

export interface RtpPacketInfo {
	rtpTimestamp: number;
	receiveTimeUs?: number;
}

export class Packet {
	timestamp = 0;
	sequenceNumber = 0;
	payloadType = 0;
	payload: Uint8Array = new Uint8Array(0);
	priority: Priority = { codecLevel: 0, redLevel: 0 };
	packetInfo: RtpPacketInfo | undefined = void 0;
	waitingTime: Stopwatch | undefined = void 0;
	frame: EncodedAudioFrame | undefined = void 0;

	clone() {
		if (this.frame) {
			throw new Error("Only a packet without a frame can be cloned");
		}
		const clone = new Packet();
		clone.timestamp = this.timestamp;
		clone.sequenceNumber = this.sequenceNumber;
		clone.payloadType = this.payloadType;
		clone.payload = this.payload.slice();
		clone.priority = { ...this.priority };
		clone.packetInfo = this.packetInfo && { ...this.packetInfo };
		return clone;
	}

	equals(rhs: Packet) {
		return (
			this.timestamp === rhs.timestamp &&
			this.sequenceNumber === rhs.sequenceNumber &&
			priorityEquals(this.priority, rhs.priority)
		);
	}

	notEquals(rhs: Packet) {
		return !this.equals(rhs);
	}

	lessThan(rhs: Packet) {
		if (this.timestamp === rhs.timestamp) {
			if (this.sequenceNumber === rhs.sequenceNumber) {
				return priorityLessThan(this.priority, rhs.priority);
			}
			return ((rhs.sequenceNumber - this.sequenceNumber) & 0xffff) < 0x7fff;
		}
		return (rhs.timestamp - this.timestamp) >>> 0 < 0x7fffffff;
	}

	greaterThan(rhs: Packet) {
		return rhs.lessThan(this);
	}

	lessThanOrEqual(rhs: Packet) {
		return !this.greaterThan(rhs);
	}

	greaterThanOrEqual(rhs: Packet) {
		return !this.lessThan(rhs);
	}

	get empty() {
		return !this.frame && this.payload.length === 0;
	}
}

export type PacketList = Packet[];
