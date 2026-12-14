// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import {
	type Arrival,
	NETWORKS,
	type NetEqRun,
	network,
	PACKET_MS,
	packetize,
	playNetEq,
	playQueue,
	RATE,
	TICK_MS,
} from "./sim.ts";
import {
	$,
	$$,
	type CanvasFrame,
	captions,
	cursor,
	decode,
	h,
	heard,
	hover,
	loadSpeech,
	ms,
	OPS,
	opKey,
	PHRASES,
	type Phrase,
	painter,
	playButton,
	seconds,
	steady,
	steps,
	stopAll,
	swimlane,
	timeAxis,
	tipLine,
	token,
	valueLines,
	wave,
} from "./ui.ts";

const TOP = 20;
const ROW = 15;

const STATS: [keyof NetEqRun["stats"], string, string, "count"?][] = [
	["concealedSamples", "Audio concealed", "How much audio NetEq filled in when packets missed their deadlines."],
	["concealmentEvents", "Concealment events", "How many separate times NetEq had to fill a gap.", "count"],
	[
		"insertedSamplesForDeceleration",
		"Added by playing slower",
		"Audio that PreemptiveExpand added to let the buffer fill.",
	],
	[
		"removedSamplesForAcceleration",
		"Removed by playing faster",
		"Audio that Accelerate took out to bring the delay down.",
	],
	[
		"packetsDiscarded",
		"Packets discarded",
		"Packets NetEq dropped, for example because they arrived twice or after their turn.",
		"count",
	],
	["fecPacketsReceived", "Redundant frames received", "Copies of earlier audio carried by later packets.", "count"],
	[
		"fecPacketsDiscarded",
		"Redundant frames discarded",
		"Backup frames NetEq dropped, for example because it already had the original.",
		"count",
	],
	["generatedNoiseSamples", "Comfort noise", "Noise the codec generated during the sender's pauses."],
	["interruptionCount", "Interruptions", "Gaps that needed at least 150 ms of concealment.", "count"],
];

type Track = "sent" | "queue" | "neteq";
interface LabResult {
	arrivals: Arrival[];
	sent: { out: Float32Array; phrases: Phrase[] };
	queue: ReturnType<typeof playQueue> & { phrases: Phrase[] };
	neteq: NetEqRun & { phrases: Phrase[] };
}
type DrawOverlay = (g: CanvasRenderingContext2D, width: number, height: number, from: number, to: number) => void;

export function lab(root: HTMLElement, source: Float32Array, signal: AbortSignal) {
	let packets = packetize(source);
	let phrases = PHRASES;
	const controls = {
		network: "wifi",
		view: 0,
		pan: 0,
	};
	const input = (name: string) => $<HTMLInputElement>(`input[name=${name}]`, root);
	const view = $<HTMLSelectElement>("select[name=view]", root);
	const laneOf = (name: Track | "ops") => $(`[data-lane=${name}]`, root);
	const names = ["sent", "queue", "neteq", "ops"] as const;
	const canvases = Object.fromEntries(names.map((n) => [n, $("canvas", laneOf(n))]));
	const cursors = names.map((n) => cursor($(".plot", laneOf(n))));
	const delayCanvas = $<HTMLCanvasElement>("#lab-delay canvas", root);
	let result: LabResult;
	let t1 = 1;

	const range = (): [number, number] => {
		const width = controls.view || t1;
		const from = Math.max(0, Math.min(t1 - width, controls.pan * (t1 - width)));
		return [from, from + width];
	};
	const lane = (name: Track, color: string, extra?: DrawOverlay) =>
		painter(canvases[name], ({ g, w, h: hh }) => {
			const player = result?.[name];
			if (!player) {
				return;
			}
			const [from, to] = range();
			extra?.(g, w, hh, from, to);
			captions(g, 0, 2, w, from, to, player.phrases);
			wave(g, player.out, (from * RATE) / 1000, (to * RATE) / 1000, 0, TOP, w, hh - TOP, token(color));
		});
	const silent: DrawOverlay = (g, w, hh, from, to) => {
		const { position } = result.queue;
		g.fillStyle = `${token("lost")}30`;
		const start = position.findIndex((p) => p >= 0);
		for (let t = start; t < position.length; t++) {
			if (position[t] < 0) {
				g.fillRect(((t * TICK_MS - from) / (to - from)) * w, TOP, (TICK_MS / (to - from)) * w + 0.5, hh - TOP);
			}
		}
	};
	const rows = () => OPS.filter((o) => o.key !== "cng" || result?.neteq.ops.includes("codecInternalCng"));
	const paints = [
		lane("sent", "op-normal"),
		lane("queue", "op-normal", silent),
		lane("neteq", "lavender"),
		painter(canvases.ops, ({ g, w }) => {
			if (result) {
				swimlane(g, 0, 0, w, ROW, rows(), result.neteq.ops, ...range());
			}
		}),
		painter(delayCanvas, (c) => result && drawDelay(c)),
	];

	const delayTop = () => {
		const run = result.neteq;
		return Math.max(100, ...run.delays.map((d) => d.delay), ...run.target, ...run.playout) * 1.12;
	};
	function drawDelay({ g, w, h: hh }: CanvasFrame) {
		const run = result.neteq;
		const [from, to] = range();
		const top = delayTop();
		const base = hh - 20;
		const x = (t: number) => ((t - from) / (to - from)) * w;
		const y = (v: number) => base - (v / top) * (base - 8);
		const values = valueLines(g, w, y, steps(top, top > 450 ? 200 : top > 220 ? 100 : 50));
		g.fillStyle = token("lavender");
		for (const d of run.delays) {
			g.beginPath();
			g.arc(x(d.ms), y(d.delay), d.reordered ? 3 : 2, 0, Math.PI * 2);
			g.fill();
		}
		const line = (values: number[], color: string, width: number) => {
			g.strokeStyle = color;
			g.lineWidth = width;
			g.lineJoin = "round";
			g.beginPath();
			for (let t = run.firstTick; t < run.ticks; t++) {
				const px = x(t * TICK_MS);
				if (t === run.firstTick) {
					g.moveTo(px, y(values[t]));
				} else {
					g.lineTo(px, y(values[t]));
				}
			}
			g.stroke();
		};
		line(run.playout, token("op-accelerate"), 2);
		line(run.target, token("pale"), 2);
		values();
		timeAxis(g, 0, base, w, from, to);
	}

	const paintAll = () => {
		for (const paint of paints) {
			paint();
		}
		const [from, to] = range();
		$("[data-out=window]", root).textContent = controls.view ? `${seconds(from)} to ${seconds(to)}` : "\u00a0";
		input("pan").disabled = !controls.view;
	};

	const net = () => ({
		...NETWORKS[controls.network].net,
		base: Number(input("base").value),
		jitter: Number(input("jitter").value),
		loss: Number(input("loss").value) / 100,
		reorder: Number(input("reorder").value) / 100,
	});
	const outputs = () => {
		for (const name of ["base", "jitter", "minDelay", "maxDelay"]) {
			$(`output[for=lab-${name}]`, root).textContent = `${input(name).value} ms`;
		}
		for (const name of ["loss", "reorder"]) {
			$(`output[for=lab-${name}]`, root).textContent = `${input(name).value}%`;
		}
		if (input("maxDelay").value === "0") {
			$("output[for=lab-maxDelay]", root).textContent = "none";
		}
	};

	let pending: ReturnType<typeof setTimeout> | undefined;
	const run = () => {
		outputs();
		clearTimeout(pending);
		pending = setTimeout(compute, 40);
	};
	function compute() {
		stopAll();
		const arrivals = network(packets.length, net(), 1);
		const options = {
			packets,
			fec: input("fec").checked,
			noTimeStretching: input("noStretch").checked,
			fastAccelerate: input("fast").checked,
			silentPlc: input("silent").checked,
			minDelayMs: Number(input("minDelay").value),
			maxDelayMs: Number(input("maxDelay").value),
		};
		const queue = playQueue(source, arrivals);
		const neteq = playNetEq(source, arrivals, options);
		const neteqPosition = Int32Array.from(neteq.timestamps, (ts, t) => (t < neteq.firstTick ? -1 : ts));
		result = {
			arrivals,
			sent: { out: source, phrases },
			queue: { ...queue, phrases: heard(phrases, queue.position) },
			neteq: { ...neteq, phrases: heard(phrases, neteqPosition) },
		};
		t1 = Math.max(queue.ticks, neteq.ticks) * TICK_MS + 60;
		canvases.ops.style.height = `${rows().length * ROW + 1}px`;
		$(".rows", laneOf("ops")).replaceChildren(
			...rows().map((o) => h("li", {}, h("i", { style: `background:var(--op-${o.key})` }), o.name)),
		);
		report();
		paintAll();
	}

	function report() {
		const { neteq, queue, arrivals } = result;
		const lost = arrivals.filter((a) => a.arrival === undefined).length;
		const duration = (v: number) => ms((v / RATE) * 1000);
		const body = $("#lab-stats tbody", root);
		const row = (label: string, value: string, meaning: string, name?: string) =>
			h(
				"tr",
				{},
				h("td", {}, label, name ? h("div", { class: "file" }, name) : null),
				h("td", { class: "num" }, value),
				h("td", {}, meaning),
			);
		body.replaceChildren(
			row("Packets lost", `${lost} of ${arrivals.length}`, "Packets that never arrived."),
			row(
				"Target delay at the end",
				ms(neteq.target.at(-1) ?? 0),
				"What NetEq was aiming for when the call ended.",
				"targetDelay",
			),
			...STATS.filter(([key]) => neteq.stats[key] > 0 || key === "concealedSamples").map(
				([key, label, meaning, kind]) =>
					row(label, kind === "count" ? String(neteq.stats[key]) : duration(neteq.stats[key]), meaning, key),
			),
			row("Silence with no jitter buffer", ms(queue.silentMs), "Time the plain queue spent empty during the sentence."),
		);
	}

	const presets = $("#lab-networks", root);
	const choose = (key: string) => {
		controls.network = key;
		const n = NETWORKS[key].net;
		input("base").value = String(n.base);
		input("jitter").value = String(n.jitter);
		input("loss").value = String(Math.round((n.loss ?? 0) * 100));
		input("reorder").value = String(Math.round((n.reorder ?? 0) * 100));
		for (const b of $$("button", presets)) {
			b.setAttribute("aria-pressed", String(b.dataset.key === key));
		}
		run();
	};
	for (const [key, { label }] of Object.entries(NETWORKS)) {
		presets.append(h("button", { type: "button", "data-key": key, onclick: () => choose(key) }, label));
	}
	for (const element of $$("#lab-controls input", root)) {
		element.addEventListener("input", run);
	}
	view.addEventListener("change", () => {
		controls.view = Number(view.value);
		paintAll();
	});
	input("pan").addEventListener("input", () => {
		controls.pan = Number(input("pan").value);
		paintAll();
	});

	const status = $("[data-out=source]", root);
	const use = (samples: Float32Array, label: string, words: Phrase[]) => {
		if (signal.aborted) {
			return;
		}
		source = samples;
		packets = packetize(source);
		phrases = words;
		status.textContent = label;
		compute();
	};
	input("file").addEventListener("change", async () => {
		const file = input("file").files?.[0];
		if (!file) {
			return;
		}
		try {
			const samples = await decode(await file.arrayBuffer());
			if (samples.length < RATE / 2) {
				throw new Error("too short");
			}
			use(samples, `${file.name}, the first ${seconds((samples.length / RATE) * 1000)}`, []);
		} catch {
			status.textContent = "Try a WAV or MP3 with at least half a second of audio in it.";
		}
	});
	const button = $<HTMLButtonElement>("button[data-do=record]", root);
	steady(button, ["recording… 6"]);
	button.addEventListener("click", async () => {
		button.disabled = true;
		let stream: MediaStream | undefined;
		const releaseMic = () => {
			for (const track of stream?.getTracks() ?? []) {
				track.stop();
			}
		};
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
			if (signal.aborted) {
				releaseMic();
				return;
			}
			const recorder = new MediaRecorder(stream);
			const chunks: Blob[] = [];
			let timer: ReturnType<typeof setInterval> | undefined;
			const stop = () => {
				clearInterval(timer);
				if (recorder.state === "recording") {
					recorder.stop();
				}
				releaseMic();
			};
			recorder.ondataavailable = (e) => chunks.push(e.data);
			recorder.onstop = async () => {
				clearInterval(timer);
				releaseMic();
				signal.removeEventListener("abort", stop);
				if (signal.aborted) {
					return;
				}
				button.disabled = false;
				button.textContent = "record 6 seconds";
				try {
					use(await decode(await new Blob(chunks).arrayBuffer()), "your recording", []);
				} catch {
					status.textContent = "Couldn't read that recording, try a file instead.";
				}
			};
			recorder.start();
			signal.addEventListener("abort", stop, { once: true });
			let left = 6;
			button.textContent = `recording… ${left}`;
			timer = setInterval(() => {
				left--;
				button.textContent = `recording… ${left}`;
				if (left <= 0) {
					stop();
				}
			}, 1000);
		} catch {
			releaseMic();
			button.disabled = false;
			status.textContent = "No microphone access, you can still choose a file.";
		}
	});
	$("[data-do=reset]", root).addEventListener("click", async () => {
		use(await loadSpeech(), "default audio", PHRASES);
	});

	const follow = (now: number) => {
		const [from, to] = range();
		for (const c of cursors) {
			c.at((now - from) / (to - from));
		}
	};
	const done = () => {
		for (const c of cursors) {
			c.at(undefined);
		}
	};
	for (const track of names) {
		if (track === "ops") continue;
		const button = $<HTMLButtonElement>(`button[data-play=${track}]`, root);
		playButton(button, () => ({ tracks: [result[track].out], onTime: follow, onEnd: done }));
	}
	const describe = (fx: number) => {
		if (!result) {
			return null;
		}
		const [from, to] = range();
		const time = from + fx * (to - from);
		const t = Math.floor(time / TICK_MS);
		const run = result.neteq;
		if (t < 0 || t >= run.ticks) {
			return [tipLine(seconds(time), "")];
		}
		const op = OPS.find((o) => o.key === opKey(run.ops[t]));
		const packet = result.arrivals[Math.floor(time / PACKET_MS)];
		return [
			tipLine(seconds(time), "since the speaker started"),
			tipLine(op ? op.name : run.ops[t] === "idle" ? "waiting" : "Normal", "at this tick"),
			tipLine(ms(run.target[t]), "target delay"),
			tipLine(ms(run.playout[t]), "behind the fastest packet"),
			...(packet && packet.arrival === undefined ? [h("div", {}, `✕ packet ${packet.seq}, sent now, was lost`)] : []),
		];
	};
	for (const canvas of [...Object.values(canvases), delayCanvas]) {
		hover(canvas, describe);
	}
	const table = $<HTMLDetailsElement>("details[data-do=table]", root);
	table.addEventListener("toggle", () => {
		if (!table.open || !result) {
			return;
		}
		const run = result.neteq;
		const body = $("#lab-delay-table tbody", root);
		const rowsOut = [];
		for (let t = run.firstTick; t < run.ticks; t += 50) {
			const late = run.delays.filter((d) => d.ms >= t * TICK_MS && d.ms < (t + 50) * TICK_MS).map((d) => d.delay);
			rowsOut.push(
				h(
					"tr",
					{},
					h("td", { class: "num" }, seconds(t * TICK_MS)),
					h("td", { class: "num" }, late.length ? ms(Math.max(...late)) : "none arrived"),
					h("td", { class: "num" }, ms(run.target[t])),
					h("td", { class: "num" }, ms(run.playout[t])),
				),
			);
		}
		body.replaceChildren(...rowsOut);
	});
	choose("wifi");
	clearTimeout(pending);
	compute();
	return () => clearTimeout(pending);
}
