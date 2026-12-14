// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { BUCKET_MS, type DelayUpdate, delayStudy, type Network } from "./sim.ts";
import {
	$,
	$$,
	cursor,
	h,
	halo,
	histogram,
	hover,
	ms,
	painter,
	steady,
	steps,
	timeAxis,
	tipLine,
	token,
	valueLines,
} from "./ui.ts";

const SECONDS = 180;
const JITTERY = [30000, 70000];
const NET: Network = {
	base: 30,
	jitter: [
		[0, 3],
		[JITTERY[0], 22],
		[JITTERY[1], 3],
	],
};

export function delayFigure(root: HTMLElement) {
	const [timeCanvas, histogramCanvas] = $$("canvas", root);
	const playhead = cursor($(".plot", root));
	const flag = h("div", { class: "flag" });
	$(".plot", root).append(flag);
	const select = $("select", root);
	steady($("button", root), ["stop"]);
	const total = SECONDS * 1000;
	let log: DelayUpdate[];
	type HistogramUpdate = DelayUpdate & { added: number; histogram: Float32Array };
	let updates: HistogramUpdate[];
	let chosen = 0;
	let top = 200;
	let timer: ReturnType<typeof setInterval> | undefined;

	const paintTime = painter(timeCanvas, ({ g, w, h: hh }) => {
		const base = hh - 20;
		const x = (t: number) => (t / total) * w;
		const y = (v: number) => base - (v / top) * (base - 16);
		g.fillStyle = `${token("lavender")}14`;
		g.fillRect(x(JITTERY[0]), 0, x(JITTERY[1]) - x(JITTERY[0]), base);
		const values = valueLines(g, w, y, steps(top, 50));
		const band = [x(JITTERY[0]), x(JITTERY[1])];
		const worse = "higher jitter";
		g.font = `12px ${token("sans")}`;
		const wide = g.measureText(worse).width;
		g.fillStyle = token("muted");
		g.textBaseline = "top";
		g.textAlign = "left";
		g.fillText(
			worse,
			wide < band[1] - band[0] ? (band[0] + band[1] - wide) / 2 : Math.min(band[0] + 4, w - wide - 2),
			2,
		);
		g.fillStyle = `${token("lavender")}66`;
		for (const e of log) {
			g.fillRect(x(e.ms), y(Math.min(top, e.delay)) - 1, 1.5, 2);
		}
		g.fillStyle = token("lavender");
		for (const e of updates) {
			g.beginPath();
			g.arc(x(e.ms), y(Math.min(top, e.added)), 2.4, 0, Math.PI * 2);
			g.fill();
		}
		g.strokeStyle = token("pale");
		g.lineWidth = 2;
		g.beginPath();
		let last: number | undefined;
		for (const e of log) {
			if (last === undefined) {
				g.moveTo(x(e.ms), y(e.target));
			} else if (e.target !== last) {
				g.lineTo(x(e.ms), y(last));
				g.lineTo(x(e.ms), y(e.target));
			}
			last = e.target;
		}
		if (last === undefined) return;
		g.lineTo(w, y(last));
		g.stroke();
		values();
		const aims = "target delay";
		g.font = `12px ${token("sans")}`;
		const since = total * (1 - (g.measureText(aims).width + 12) / w);
		let high = last;
		let before: number | undefined;
		for (const e of log) {
			if (e.ms < since) {
				before = e.target;
			} else {
				high = Math.max(high, e.target);
			}
		}
		g.textAlign = "right";
		g.textBaseline = "bottom";
		halo(g, aims, w - 4, y(Math.max(high, before ?? 0)) - 5, token("pale"));
		timeAxis(g, 0, base, w, 0, total);
	});

	const paintHistogram = painter(histogramCanvas, (c) => {
		const entry = updates[chosen];
		if (!entry) {
			return;
		}
		histogram(c, entry.histogram, {
			buckets: Math.ceil(top / BUCKET_MS),
			bucketMs: BUCKET_MS,
			targetMs: entry.underrun,
			cover: Number(select.value),
			landed: Math.floor(entry.added / BUCKET_MS),
			words: "this half second went in here",
		});
	});
	hover(histogramCanvas, (fx) => {
		const entry = updates[chosen];
		if (!entry) {
			return null;
		}
		const i = Math.min(Math.ceil(top / BUCKET_MS) - 1, Math.floor(fx * Math.ceil(top / BUCKET_MS)));
		const percent = (value: number) =>
			`${value >= 0.1 || value === 0 ? Math.round(value * 100) : (value * 100).toFixed(1)}%`;
		let sum = 0;
		for (let b = 0; b <= i; b++) {
			sum += entry.histogram[b] ?? 0;
		}
		return [
			tipLine(`${i * BUCKET_MS} to ${(i + 1) * BUCKET_MS} ms`, "late"),
			tipLine(percent(entry.histogram[i] ?? 0), "of the half seconds, weighted"),
			tipLine(percent(Math.min(1, sum)), "running total up to here"),
		];
	});

	const choose = (index: number) => {
		chosen = Math.max(0, Math.min(updates.length - 1, index));
		const entry = updates[chosen];
		playhead.at(entry.ms / total);
		const side = entry.ms / total > 0.6;
		flag.textContent = `${(entry.ms / 1000).toFixed(1)} s, histogram below`;
		flag.style.left = side ? "" : `calc(${(entry.ms / total) * 100}% + 6px)`;
		flag.style.right = side ? `calc(${(1 - entry.ms / total) * 100}% + 6px)` : "";
		const weight = Math.max(1 - 0.983, Math.min(1, 2 / (chosen + 1)));
		$("[data-out=time]", root).textContent = `${(entry.ms / 1000).toFixed(1)} s`;
		$("[data-out=added]", root).textContent = ms(entry.added);
		$("[data-out=weight]", root).textContent = `${(weight * 100).toFixed(weight < 0.1 ? 1 : 0)}%`;
		$("[data-out=target]", root).textContent = ms(entry.target);
		$("[data-out=rule]", root).textContent = (entry.reorder ?? 0) > entry.underrun ? "reordering" : "late packets";
		paintHistogram();
	};
	const nearest = (time: number) => {
		let best = 0;
		for (let i = 0; i < updates.length; i++) {
			if (updates[i].ms <= time) {
				best = i;
			}
		}
		return best;
	};
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
		$("button", root).textContent = "run";
	};
	const pick = (event: PointerEvent) => {
		stop();
		choose(nearest((event.offsetX / timeCanvas.clientWidth) * total));
	};
	timeCanvas.addEventListener("pointerdown", (event) => {
		timeCanvas.setPointerCapture(event.pointerId);
		pick(event);
	});
	timeCanvas.addEventListener("pointermove", (event) => {
		if (event.buttons & 1) {
			pick(event);
		}
	});
	timeCanvas.addEventListener("keydown", (event) => {
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			stop();
			choose(chosen + (event.key === "ArrowLeft" ? -1 : 1));
			event.preventDefault();
		}
	});
	hover(timeCanvas, (fx) => {
		const entry = updates[nearest(fx * total)];
		return [
			tipLine(`${(entry.ms / 1000).toFixed(1)} s`, "into the call"),
			tipLine(ms(entry.target), "target delay"),
			h("div", {}, "click for the histogram here"),
		];
	});
	$("button", root).addEventListener("click", () => {
		if (timer) {
			stop();
			return;
		}
		$("button", root).textContent = "stop";
		if (chosen >= updates.length - 1) {
			choose(0);
		}
		timer = setInterval(() => {
			if (chosen >= updates.length - 1) {
				stop();
			} else {
				choose(chosen + 1);
			}
		}, 45);
	});
	const load = () => {
		stop();
		log = delayStudy(SECONDS, NET, 3, { quantile: Number(select.value) });
		updates = log.filter((e): e is HistogramUpdate => e.histogram !== undefined && e.added !== undefined);
		top = Math.ceil((Math.max(...log.map((e) => Math.max(e.delay, e.target))) + 20) / 50) * 50;
		paintTime();
		choose(chosen);
	};
	select.addEventListener("change", load);
	load();
	return stop;
}
