// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { $, $$, halo, packetBox, painter, reserve, steady, token } from "./ui.ts";

const COPY_RATE = 4000;
const PACKET_MS = 5;
const PACKETS = 5;
const CLOSE_MS = 0.6;
const PER_PACKET = (COPY_RATE * PACKET_MS) / 1000;
const RATES = [48000, 44100];

interface Place {
	whole: number;
	part: number;
	of: number;
}
const place = (numerator: number, denominator: number): Place => ({
	whole: Math.floor(numerator / denominator),
	part: numerator % denominator,
	of: denominator,
});
const value = (p: Place) => p.whole + p.part / p.of;
const written = (p: Place) =>
	p.part === 0 ? String(p.whole) : `${p.whole}${(p.part / p.of).toFixed(3).replace(/0+$/, "").slice(1)}`;
const time = (msValue: number) => `${msValue} ms`;

export function rates(root: HTMLElement) {
	const [closeCanvas, packetCanvas] = $$("canvas", root);
	const slider = $<HTMLInputElement>("input[type=range]", root);
	const output = $("[data-out=at]", root);
	const status = $("[data-out=where]", root);
	let rate = 44100;

	const copy = (k: number) => place(rate * k, COPY_RATE);
	const edge = (n: number) => place(rate * PACKET_MS * n, 1000);
	const start = (n: number) => Math.round(value(edge(n)));
	const length = (n: number) => start(n) - start(n - 1);

	const describe = (k: number) => {
		const c = copy(k);
		let words =
			c.part === 0
				? `Copy sample ${k} is sample ${c.whole}, right on it.`
				: `Copy sample ${k} falls at sample ${written(c)}, ${c.part * 2 === c.of ? "halfway " : ""}between ${c.whole} and ${c.whole + 1}.`;
		if (k > 0 && k % PER_PACKET === 0) {
			const n = k / PER_PACKET;
			words +=
				c.part === 0
					? ` Packet ${n} ends there too, on a whole sample, so it's ${length(n)} samples long.`
					: ` Packet ${n} ends there too, so stray makes it ${length(n)} samples long and starts the next one at ${start(n)}.`;
		}
		return words;
	};

	const paintClose = painter(closeCanvas, ({ g, w, h }) => {
		const middle = Number(slider.value);
		const from = middle - CLOSE_MS / 2;
		const to = middle + CLOSE_MS / 2;
		const x = (t: number) => ((t - from) / (to - from)) * w;
		const sampleMs = 1000 / rate;
		const ruler = h - 34;
		const ink = token("lavender");
		const edgeInk = token("pale");
		const k = Math.round(middle * 4);
		const centre = copy(k);
		const left = Math.max(0, x(0));
		g.fillStyle = token("axis");
		g.fillRect(left, ruler, w - left, 1);
		for (let i = Math.max(0, Math.ceil(from / sampleMs)); i * sampleMs <= to; i++) {
			const near = centre.part !== 0 && (i === centre.whole || i === centre.whole + 1);
			g.fillStyle = near ? token("pale") : token("axis");
			g.fillRect(Math.round(x(i * sampleMs)) - 0.5, ruler - (near ? 6 : 4), near ? 1.5 : 1, near ? 13 : 9);
		}
		g.textBaseline = "top";
		for (let j = Math.max(0, Math.ceil(from * 4)); j <= Math.floor(to * 4); j++) {
			const px = x(j / 4);
			const atEdge = j % PER_PACKET === 0;
			const color = atEdge ? edgeInk : ink;
			g.fillStyle = color;
			g.fillRect(px - (atEdge ? 1 : 0.75), atEdge ? 14 : 18, atEdge ? 2 : 1.5, ruler - (atEdge ? 14 : 18));
			g.beginPath();
			g.arc(px, ruler, 4, 0, Math.PI * 2);
			if (copy(j).part === 0) {
				g.fill();
			} else {
				g.fillStyle = token("surface");
				g.fill();
				g.lineWidth = 1.5;
				g.strokeStyle = color;
				g.stroke();
			}
			g.font = `${j === k ? "600 " : ""}10px ${token("mono")}`;
			g.textAlign = "center";
			const label = atEdge && j > 0 ? `${time(j / 4)}, packet edge` : time(j / 4);
			const half = g.measureText(label).width / 2;
			halo(g, label, Math.min(Math.max(px, half + 1), w - half - 1), 1, j === k ? color : token("muted"));
		}
		g.font = `600 11px ${token("mono")}`;
		g.textAlign = "center";
		const cx = x(k / 4);
		halo(g, written(centre), cx, ruler + 9, k % PER_PACKET === 0 ? edgeInk : ink);
		if (centre.part !== 0) {
			g.font = `10px ${token("mono")}`;
			g.textAlign = "right";
			halo(g, String(centre.whole), x(centre.whole * sampleMs) - 3, ruler + 23, token("muted"));
			g.textAlign = "left";
			halo(g, String(centre.whole + 1), x((centre.whole + 1) * sampleMs) + 3, ruler + 23, token("muted"));
		}
		if (k > 0 && k % PER_PACKET === 0 && centre.part !== 0) {
			const sx = x(start(k / PER_PACKET) * sampleMs);
			g.fillStyle = edgeInk;
			g.beginPath();
			g.moveTo(sx, ruler - 8);
			g.lineTo(sx - 4, ruler - 15);
			g.lineTo(sx + 4, ruler - 15);
			g.closePath();
			g.fill();
		}
	});

	const paintPackets = painter(packetCanvas, ({ g, w }) => {
		const total = PACKETS * PACKET_MS;
		const x = (t: number) => 1 + (t / total) * (w - 2);
		const top = 8;
		const boxH = 24;
		const middle = Number(slider.value);
		const a = x(Math.max(0, middle - CLOSE_MS / 2));
		const b = x(Math.min(total, middle + CLOSE_MS / 2));
		g.fillStyle = `${token("lavender")}40`;
		g.fillRect(a, 0, Math.max(3, b - a), top + boxH + 6);
		for (let n = 1; n <= PACKETS; n++) {
			packetBox(g, x((n - 1) * PACKET_MS) + 1, top, x(PACKET_MS) - x(0) - 2, boxH, length(n), {
				stroke: token("axis"),
				ink: token("pale"),
			});
		}
		g.font = `10px ${token("mono")}`;
		g.textBaseline = "top";
		for (let n = 0; n <= PACKETS; n++) {
			const label = written(edge(n));
			const px = x(n * PACKET_MS);
			g.textAlign = n === 0 ? "left" : n === PACKETS ? "right" : "center";
			g.fillStyle = edge(n).part === 0 ? token("muted") : token("pale");
			g.fillText(label, px, top + boxH + 8);
		}
	});

	const statuses = (r: number) => {
		const saved = rate;
		rate = r;
		const all = Array.from({ length: Number(slider.max) * 4 + 1 }, (_, k) => describe(k));
		rate = saved;
		return all;
	};
	reserve(status, RATES.flatMap(statuses));
	steady(output, [time(Number(slider.max) - 0.25)]);

	const update = () => {
		const middle = Number(slider.value);
		const k = Math.round(middle * 4);
		for (const button of $$("[data-rate]", root)) {
			button.setAttribute("aria-pressed", String(Number(button.dataset.rate) === rate));
		}
		output.textContent = time(middle);
		$("[data-out=copy]", root).textContent = written(copy(1));
		$("[data-out=packet]", root).textContent = written(edge(1));
		let again = 1;
		while (copy(again).part !== 0) {
			again++;
		}
		$("[data-out=again]", root).textContent = (again === 1 ? "¼ ms" : time(again / 4)).replace(" ", "\u00a0");
		const words = describe(k);
		status.textContent = words;
		closeCanvas.setAttribute(
			"aria-label",
			`A ruler of samples at ${rate / 1000} kHz from ${time(Math.max(0, middle - CLOSE_MS / 2))} to ${time(middle + CLOSE_MS / 2)}, with the copy's samples marked. ${words}`,
		);
		packetCanvas.setAttribute(
			"aria-label",
			`Five 5 ms packets at ${rate / 1000} kHz, ${Array.from({ length: PACKETS }, (_, i) => length(i + 1)).join(", ")} samples long.`,
		);
		paintClose();
		paintPackets();
	};
	for (const button of $$("[data-rate]", root)) {
		button.addEventListener("click", () => {
			rate = Number(button.dataset.rate);
			update();
		});
	}
	slider.addEventListener("input", update);
	update();
}
