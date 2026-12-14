// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { NETWORKS, type NetEqRun, network, PACKET_MS, PACKET_SAMPLES, playNetEq, RATE, TICK_MS } from "./sim.ts";
import {
	$,
	$$,
	cursor,
	h,
	hover,
	ms,
	OPS,
	opColor,
	opKey,
	painter,
	play,
	reserve,
	seconds,
	stopAll,
	swimlane,
	timeAxis,
	tipLine,
	token,
	wave,
} from "./ui.ts";

const NAMES: Record<string, string> = {
	idle: "Waiting",
	normal: "Normal",
	expand: "Expand",
	merge: "Merge",
	accelerate: "Accelerate",
	preemptiveExpand: "PreemptiveExpand",
	codecPlc: "Codec concealment",
	codecInternalCng: "Comfort noise",
};

export function explain(run: NetEqRun, t: number) {
	const op = run.ops[t];
	const head = Math.floor(run.timestamps[t] / PACKET_SAMPLES);
	const stretch = run.stretches.find((s) => s.tick === t);
	const playout = run.playout[t];
	const target = run.target[t];
	const high = target + run.maxDelay[t] + 20;
	const removed = stretch ? ms((stretch.period / RATE) * 1000) : "";
	const missing = run.packets.find((p) => p.seq >= head && (p.decodeTick === undefined || p.decodeTick > t));
	const fate = (p: NetEqRun["packets"][number] | undefined) => {
		if (!p) {
			return "Expand continues the last sound while we wait for a frame to play.";
		}
		const behind = run.packets.some(
			(q) => q.seq > p.seq && q.insertTick !== undefined && q.insertTick <= t && (q.decodeTick ?? t + 1) > t,
		);
		const order = behind ? " The packets that are waiting come after it, and audio has to play in order." : "";
		if (p.arrival === undefined) {
			return `It's packet ${p.seq}'s turn, and ${p.seq} was lost on the way. Expand continues the last sound in its place.${order}`;
		}
		if (p.insertTick !== undefined && p.insertTick > t) {
			return `It's packet ${p.seq}'s turn, and ${p.seq} is still on the wire, ${ms(p.insertTick * TICK_MS - t * TICK_MS)} away. Expand continues the last sound while we wait.${order}`;
		}
		return `Packet ${p.seq} is here, but NetEq isn't starting on it yet. Expand continues the last sound for now.`;
	};
	switch (op) {
		case "idle":
			return "Waiting for the first packet.";
		case "normal": {
			const decoded = run.packets.filter((p) => p.decodeTick === t);
			const what = decoded.length
				? `Everything's here, NetEq decodes and plays #${decoded.map((p) => p.seq).join(" and #")}.`
				: "The next 10 ms are already decoded, NetEq takes them from the sync buffer.";
			if (decoded.length && playout < target && run.rawOps[t] === "normal") {
				if (run.stretches.some((s) => s.tick < t && s.tick >= t - 6 && s.returnCode !== "noStretch")) {
					return `${what} The delay is below target. The last stretch was too recent, the 50 ms cooldown still applies.`;
				}
				if (t - run.firstTick < 7) {
					return `${what} The delay is below target. At the start of a call NetEq gives the buffer 60 ms before it tries a stretch.`;
				}
				if (run.ops[t - 1] === "expand") {
					return `${what} The delay is below target, but this is the first speech after Expand. Normal fades the voice back in.`;
				}
			}
			return what;
		}
		case "expand":
			return `We need another 10 ms. ${fate(missing)}`;
		case "codecPlc":
			return `The codec fills in the missing audio for this block. ${missing ? (missing.arrival === undefined ? `Packet ${missing.seq} was lost on the way.` : `Packet ${missing.seq} isn't here yet.`) : ""}`;
		case "merge":
			return "Speech is back. Merge slides the decoded voice along the end of Expand until the waves line up, and cross-fades there.";
		case "accelerate":
			if (stretch?.returnCode === "noStretch") {
				return `The delay is ${ms(playout)} and the upper limit is ${ms(high)}. NetEq tried to cut a pitch period but the correlation was only ${stretch.alike.toFixed(2)}, so this block plays at normal speed.`;
			}
			return `The delay is ${ms(playout)} and the upper limit is ${ms(high)}. NetEq catches up by cutting a pitch period of ${removed} and cross-fading the join.`;
		case "preemptiveExpand":
			if (stretch?.returnCode === "noStretch") {
				return `The delay is ${ms(playout)} against a target of ${ms(target)}. NetEq tried to repeat a pitch period but the correlation was only ${stretch.alike.toFixed(2)}, so this block plays at normal speed.`;
			}
			return `The delay is ${ms(playout)} against a target of ${ms(target)}. Repeating a ${removed} pitch period buys the next packet a little more time.`;
		case "codecInternalCng":
			return "The sender signaled a pause, so NetEq plays the codec's comfort noise until speech comes back.";
		default:
			return "";
	}
}

export function machine(root: HTMLElement, source: Float32Array) {
	const count = Math.floor(source.length / PACKET_SAMPLES);
	const select = $("select", root);
	const [waitingCanvas, delayCanvas, timelineCanvas] = $$("canvas", root);
	const playhead = cursor($(".plot", root));
	let run: NetEqRun;
	let tick = 0;
	let handle: ReturnType<typeof play> | undefined;
	let slow: ReturnType<typeof setInterval> | undefined;

	reserve($(".why", root), [
		"We need another 10 ms. It's packet 188's turn, and 188 is still on the wire, 100 ms away. Expand continues the last sound while we wait. The packets that are waiting come after it, and audio has to play in order.",
		"The delay is 187 ms against a target of 120 ms. NetEq tried to repeat a pitch period but the correlation was only 0.62, so this block plays at normal speed.",
	]);
	reserve($("[data-out=limits]", root), "dashed is the target, 220 ms. slower below it, faster from 1060 ms up");
	const setTick = (t: number) => {
		tick = Math.max(0, Math.min(run.ticks - 1, Math.round(t)));
		const op = run.ops[tick];
		$(".op span", root).textContent = NAMES[op] ?? op;
		$(".op i", root).style.background = op === "idle" ? token("axis") : opColor(op);
		$(".why", root).textContent = explain(run, tick);
		$(".clock", root).textContent = `tick ${tick} · ${seconds(tick * TICK_MS)} in`;
		const high = run.target[tick] + run.maxDelay[tick] + 20;
		$("[data-out=limits]", root).textContent =
			`dashed is the target, ${ms(run.target[tick])}. slower below it, faster from ${ms(high)} up`;
		playhead.at(place((tick + 0.5) / run.ticks));
		paintWaiting();
		paintDelay();
	};

	const SLOTS = 12;
	const BEFORE = 3;
	const slot = (seq: number) => {
		const p = run.packets[seq];
		if (!p) {
			return "none";
		}
		if (p.decodeTick !== undefined && p.decodeTick <= tick) {
			return p.recovered ? "recovered" : "played";
		}
		if (p.insertTick !== undefined && p.insertTick <= tick) {
			return p.decodeTick === undefined ? "late" : "waiting";
		}
		return p.arrival === undefined ? "lost" : "flying";
	};
	const paintWaiting = painter(waitingCanvas, ({ g, w, h: hh }) => {
		if (!run) {
			return;
		}
		const head = Math.floor(run.timestamps[tick] / PACKET_SAMPLES);
		const width = w / SLOTS;
		g.font = `${width < 26 ? 10 : 11}px ${token("mono")}`;
		g.textAlign = "center";
		g.textBaseline = "middle";
		for (let i = 0; i < SLOTS; i++) {
			const seq = head - BEFORE + i;
			const state = run.ops[tick] === "idle" && seq < 0 ? "none" : slot(seq);
			if (state === "none") {
				continue;
			}
			const x = i * width + 2;
			const y = 22;
			const bw = width - 4;
			const bh = 34;
			g.lineWidth = 1.5;
			g.setLineDash([]);
			g.beginPath();
			g.roundRect(x, y, bw, bh, 5);
			if (state === "waiting") {
				g.fillStyle = token("lavender");
				g.fill();
			} else if (state === "played" || state === "recovered") {
				g.fillStyle = state === "recovered" ? `${token("op-merge")}66` : `${token("op-normal")}40`;
				g.fill();
			} else {
				g.setLineDash([3, 3]);
				g.strokeStyle = state === "lost" ? token("lost") : token("axis");
				g.stroke();
				g.setLineDash([]);
			}
			g.fillStyle = state === "waiting" ? token("surface") : state === "lost" ? token("lost") : token("faint");
			if (bw > 15) {
				g.fillText(String(seq), x + bw / 2, y + bh / 2 - (state === "lost" || state === "late" ? 6 : 0));
			}
			if (state === "lost") {
				g.fillText("✕", x + bw / 2, y + bh / 2 + 8);
			} else if (state === "late") {
				g.fillText("late", x + bw / 2, y + bh / 2 + 8);
			}
		}
		const x = BEFORE * width + ((run.timestamps[tick] % PACKET_SAMPLES) / PACKET_SAMPLES) * width;
		g.fillStyle = token("pale");
		g.fillRect(Math.round(x), 14, 2, 50);
		g.textAlign = "left";
		g.textBaseline = "top";
		g.font = `11px ${token("sans")}`;
		g.fillText("playing now", x + 6, 2);
		g.fillStyle = token("faint");
		g.textAlign = "right";
		g.fillText("later audio →", w - 2, 2);
		const waiting = run.packets.filter((p) => slot(p.seq) === "waiting").length;
		g.textAlign = "left";
		g.fillStyle = token("muted");
		g.fillText(
			waiting === 0
				? "packet buffer empty"
				: `${waiting} ${waiting === 1 ? "packet" : "packets"} queued (${waiting * PACKET_MS} ms of audio)`,
			2,
			hh - 16,
		);
	});
	hover(waitingCanvas, (fx) => {
		if (!run) {
			return null;
		}
		const seq = Math.floor(run.timestamps[tick] / PACKET_SAMPLES) - BEFORE + Math.floor(fx * SLOTS);
		const p = run.packets[seq];
		if (!p) {
			return null;
		}
		const words = {
			played: "decoded and played",
			recovered: "rebuilt from the copy in the next packet",
			waiting: "waiting in the packet buffer",
			late: "arrived after its playback deadline",
			lost: "lost on the way",
			none: "",
			flying: p.arrival === undefined ? "" : `still in transit, due at ${seconds(p.arrival)}`,
		};
		return [tipLine(`packet ${seq}`, `sent at ${seconds(p.sent)}`), h("div", {}, words[slot(seq)] ?? "")];
	});

	const paintDelay = painter(delayCanvas, ({ g, w, h: hh }) => {
		if (!run) {
			return;
		}
		const max = Math.max(200, ...run.playout) * 1.12;
		const x = (v: number) => (v / max) * w;
		const target = run.target[tick];
		const high = target + run.maxDelay[tick] + 20;
		const base = hh - 22;
		const top = 26;
		g.fillStyle = `${token("op-preemptiveExpand")}22`;
		g.fillRect(0, top, x(target), base - top);
		g.fillStyle = `${token("op-normal")}1f`;
		g.fillRect(x(target), top, x(high) - x(target), base - top);
		g.fillStyle = `${token("op-accelerate")}22`;
		g.fillRect(x(high), top, w - x(high), base - top);
		g.font = `11px ${token("sans")}`;
		g.textBaseline = "top";
		g.fillStyle = token("muted");
		g.textAlign = "left";
		if (x(target) > 64) {
			g.fillText("play slower", 4, top + 4);
		}
		g.textAlign = "right";
		if (w - x(high) > 64) {
			g.fillText("play faster", w - 4, top + 4);
		}
		g.textAlign = "center";
		if (x(high) - x(target) > 50) {
			g.fillText("leave it", (x(target) + x(high)) / 2, top + 4);
		}
		g.strokeStyle = token("pale");
		g.lineWidth = 1.5;
		g.setLineDash([4, 3]);
		g.beginPath();
		g.moveTo(Math.round(x(target)) + 0.5, top);
		g.lineTo(Math.round(x(target)) + 0.5, base);
		g.stroke();
		g.setLineDash([]);
		const at = x(run.playout[tick]);
		g.fillStyle = token("pale");
		g.fillRect(Math.round(at) - 1, 16, 3, base - 16);
		g.beginPath();
		g.moveTo(at - 6, 10);
		g.lineTo(at + 6, 10);
		g.lineTo(at, 18);
		g.fill();
		g.textBaseline = "top";
		g.textAlign = at > w - 150 ? "right" : "left";
		g.fillText(`playing ${ms(run.playout[tick])} behind`, at + (g.textAlign === "left" ? 9 : -9), 2);
		timeAxis(g, 0, base, w, 0, max, { unit: "ms" });
	});

	const ROWS = OPS.slice(0, 4);
	const ROW = 13;
	const gutter = () => (timelineCanvas.clientWidth >= 520 ? 132 : 0);
	const across = (fx: number) => {
		const w = timelineCanvas.clientWidth || 1;
		return Math.max(0, Math.min(1, (fx * w - gutter()) / (w - gutter())));
	};
	const place = (fraction: number) => {
		const w = timelineCanvas.clientWidth || 1;
		return (gutter() + fraction * (w - gutter())) / w;
	};
	const paintTimeline = painter(timelineCanvas, ({ g, w, h: hh }) => {
		if (!run) {
			return;
		}
		const t1 = run.ticks * TICK_MS;
		const left = gutter();
		const waveHeight = hh - 18 - ROWS.length * ROW - 6;
		wave(g, run.out, 0, run.out.length, left, 0, w - left, waveHeight, token("lavender"));
		swimlane(g, left, waveHeight + 4, w - left, ROW, ROWS, run.ops, 0, t1);
		timeAxis(g, left, hh - 18, w - left, 0, t1);
		if (left) {
			g.font = `11px ${token("sans")}`;
			g.textAlign = "right";
			g.textBaseline = "middle";
			ROWS.forEach((row, r) => {
				g.fillStyle = opColor(row.key);
				g.fillRect(left - 14, waveHeight + 4 + r * ROW + 3, 8, ROW - 5);
				g.fillStyle = token("muted");
				g.fillText(row.name, left - 19, waveHeight + 4 + r * ROW + ROW / 2 + 1);
			});
			g.fillText("What NetEq played", left - 6, waveHeight / 2);
		}
		playhead.at(place((tick + 0.5) / run.ticks));
	});
	const stop = () => {
		clearInterval(slow);
		slow = undefined;
		handle?.stop();
		handle = undefined;
		for (const b of $$("[data-do]", root)) {
			b.setAttribute("aria-pressed", "false");
		}
	};
	const seek = (event: PointerEvent) => {
		const box = timelineCanvas.getBoundingClientRect();
		stop();
		setTick(across((event.clientX - box.left) / box.width) * run.ticks);
	};
	timelineCanvas.addEventListener("pointerdown", (event) => {
		timelineCanvas.setPointerCapture(event.pointerId);
		seek(event);
	});
	timelineCanvas.addEventListener("pointermove", (event) => {
		if (event.buttons & 1) {
			seek(event);
		}
	});
	const actions: Record<string, (button: HTMLElement) => void> = {
		play(button) {
			if (tick >= run.ticks - 2) {
				setTick(0);
			}
			button.setAttribute("aria-pressed", "true");
			handle = play([run.out], {
				fromMs: tick * TICK_MS,
				onTime: (now) => setTick(Math.floor(now / TICK_MS)),
				onEnd: () => {
					handle = undefined;
					button.setAttribute("aria-pressed", "false");
				},
			});
		},
		slow(button) {
			stopAll();
			button.setAttribute("aria-pressed", "true");
			slow = setInterval(() => {
				if (tick >= run.ticks - 1) {
					stop();
				} else {
					setTick(tick + 1);
				}
			}, 200);
		},
		back: () => setTick(tick - 1),
		forward: () => setTick(tick + 1),
		next() {
			for (let t = tick + 1; t < run.ticks; t++) {
				if (run.ops[t] !== "normal" && run.ops[t] !== run.ops[t - 1]) {
					setTick(t);
					return;
				}
			}
		},
	};
	for (const button of $$("[data-do]", root)) {
		button.addEventListener("click", () => {
			const busy = button.getAttribute("aria-pressed") === "true";
			stop();
			if (!busy) {
				const action = button.dataset.do;
				if (action) actions[action]?.(button);
			}
		});
	}
	root.addEventListener("keydown", (event) => {
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			stop();
			setTick(tick + (event.key === "ArrowLeft" ? -1 : 1));
			event.preventDefault();
		}
	});

	const load = () => {
		stop();
		run = playNetEq(source, network(count, NETWORKS[select.value].net, 1));
		paintTimeline();
		const first = run.ops.findIndex((op, t) => t > run.firstTick + 60 && op === "expand");
		setTick(first > 0 ? first : run.firstTick + 30);
	};
	for (const [key, { label }] of Object.entries(NETWORKS)) {
		select.append(h("option", { value: key, selected: key === "wifi" }, label));
	}
	select.addEventListener("change", load);
	hover(timelineCanvas, (fx) => {
		const t = Math.min(run.ticks - 1, Math.floor(across(fx) * run.ticks));
		const key = opKey(run.ops[t]);
		return [tipLine(seconds(t * TICK_MS), NAMES[run.ops[t]] ?? key), h("div", {}, "click to jump here")];
	});
	load();
	return stop;
}
