// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from modules/audio_coding/neteq/packet_arrival_history.cc in libwebrtc,
// revision 7ee28f0a632f490d12f8e9ad79f455d01c6abb19.

import type { Clock } from "./clock.ts";
import { SeqNumUnwrapper } from "./sequence-number-unwrapper.ts";

interface PacketArrival {
	rtpTimestamp: number;
	arrivalTimestamp: number;
	lengthSamples: number;
}

const same = (a: PacketArrival, b: PacketArrival | undefined) =>
	b !== void 0 &&
	a.rtpTimestamp === b.rtpTimestamp &&
	a.arrivalTimestamp === b.arrivalTimestamp &&
	a.lengthSamples === b.lengthSamples;
const lateness = (packet: PacketArrival) => packet.arrivalTimestamp - packet.rtpTimestamp;

export class PacketArrivalHistory {
	#clock: Clock;
	#windowMs: number;
	#sampleRateKhz = 0;
	#timestampUnwrapper = new SeqNumUnwrapper(2 ** 32);
	#history: PacketArrival[] = [];
	#minArrivals: PacketArrival[] = [];
	#maxArrivals: PacketArrival[] = [];

	constructor(clock: Clock, windowMs: number) {
		this.#clock = clock;
		this.#windowMs = windowMs;
	}

	set sampleRate(hz: number) {
		this.#sampleRateKhz = Math.trunc(hz / 1000);
	}

	get size() {
		return this.#history.length;
	}

	insert(rtpTimestamp: number, lengthSamples: number) {
		const arrivalTimestamp = this.#now();
		const packet = { rtpTimestamp: this.#timestampUnwrapper.unwrap(rtpTimestamp), arrivalTimestamp, lengthSamples };
		if (this.#isObsolete(packet) || this.#contains(packet)) {
			return false;
		}
		let at = this.#history.length;
		while (at > 0 && (this.#history[at - 1]?.rtpTimestamp ?? 0) > packet.rtpTimestamp) {
			at--;
		}
		if (this.#history[at - 1]?.rtpTimestamp === packet.rtpTimestamp) {
			return true;
		}
		this.#history.splice(at, 0, packet);
		if (at !== this.#history.length - 1) {
			return true;
		}
		for (let oldest = this.#history[0]; oldest && this.#isObsolete(oldest); oldest = this.#history[0]) {
			if (same(oldest, this.#minArrivals[0])) {
				this.#minArrivals.shift();
			}
			if (same(oldest, this.#maxArrivals[0])) {
				this.#maxArrivals.shift();
			}
			this.#history.shift();
		}
		for (
			let last = this.#minArrivals.at(-1);
			last && lateness(packet) <= lateness(last);
			last = this.#minArrivals.at(-1)
		) {
			this.#minArrivals.pop();
		}
		for (
			let last = this.#maxArrivals.at(-1);
			last && lateness(packet) >= lateness(last);
			last = this.#maxArrivals.at(-1)
		) {
			this.#maxArrivals.pop();
		}
		this.#minArrivals.push(packet);
		this.#maxArrivals.push(packet);
		return true;
	}

	reset() {
		this.#history = [];
		this.#minArrivals = [];
		this.#maxArrivals = [];
		this.#timestampUnwrapper.reset();
	}

	getDelayMs(rtpTimestamp: number) {
		const unwrapped = this.#timestampUnwrapper.peekUnwrap(rtpTimestamp);
		return this.#delayMs({ rtpTimestamp: unwrapped, arrivalTimestamp: this.#now(), lengthSamples: 0 });
	}

	getMaxDelayMs() {
		const slowest = this.#maxArrivals[0];
		return slowest ? this.#delayMs(slowest) : 0;
	}

	isNewestRtpTimestamp(rtpTimestamp: number) {
		const newest = this.#history.at(-1);
		return !newest || this.#timestampUnwrapper.peekUnwrap(rtpTimestamp) === newest.rtpTimestamp;
	}

	#now() {
		return Math.round(this.#clock.now() * this.#sampleRateKhz);
	}

	#delayMs(packet: PacketArrival) {
		const fastest = this.#minArrivals[0];
		if (!fastest) {
			return 0;
		}
		const ms = (samples: number) => Math.trunc(samples / this.#sampleRateKhz);
		return Math.max(
			ms(packet.arrivalTimestamp) - ms(fastest.arrivalTimestamp) - (ms(packet.rtpTimestamp) - ms(fastest.rtpTimestamp)),
			0,
		);
	}

	#isObsolete(packet: PacketArrival) {
		const newest = this.#history.at(-1);
		return newest !== void 0 && packet.rtpTimestamp + this.#windowMs * this.#sampleRateKhz < newest.rtpTimestamp;
	}

	#contains(packet: PacketArrival) {
		let at = this.#history.length;
		while (at > 0 && (this.#history[at - 1]?.rtpTimestamp ?? 0) > packet.rtpTimestamp) {
			at--;
		}
		const before = this.#history[at - 1];
		return (
			before !== void 0 &&
			before.rtpTimestamp <= packet.rtpTimestamp &&
			before.rtpTimestamp + before.lengthSamples >= packet.rtpTimestamp + packet.lengthSamples
		);
	}
}
