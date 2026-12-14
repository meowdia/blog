// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { delayFigure } from "./delay.ts";
import { silence } from "./dtx.ts";
import { redundancy } from "./fec.ts";
import { gap, tiny } from "./gap.ts";
import { lab } from "./lab.ts";
import { machine } from "./machine.ts";
import { conceal, stretching } from "./ops.ts";
import { audioBasics, hear, problem } from "./problem.ts";
import { rates } from "./rates.ts";
import { recover } from "./recover.ts";
import { late, pair } from "./toys.ts";
import { $, h, loadSpeech, mountCanvasTools, settle } from "./ui.ts";

type Start = typeof hear | typeof lab | typeof delayFigure;
const NO_AUDIO: Start[] = [audioBasics, delayFigure, pair, late, rates];
export function mountFigures(article: HTMLElement) {
	const leave = new AbortController();
	const closeCanvases = mountCanvasTools($("#fig-hear", article));
	settle(article);
	const figures: [string, Start][] = [
		["#fig-basics", audioBasics],
		["#fig-hear", hear],
		["#fig-pair", pair],
		["#neteq-players", problem],
		["#fig-tiny", tiny],
		["#fig-machine", machine],
		["#fig-gap", gap],
		["#fig-conceal", conceal],
		["#stretch-comparison", stretching],
		["#fig-late", late],
		["#fig-delay", delayFigure],
		["#fig-fec", redundancy],
		["#fig-recover", recover],
		["#fig-dtx", silence],
		["#neteq-lab", lab],
		["#fig-rates", rates],
	];
	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (entry.isIntersecting) {
					observer.unobserve(entry.target);
					void startFigure(entry.target);
				}
			}
		},
		{ rootMargin: "800px" },
	);
	const starts = new Map<Element, Start>();
	for (const [selector, start] of figures) {
		const target = $(selector, article);
		starts.set(target, start);
		observer.observe(target);
	}
	async function startFigure(target: Element) {
		const start = starts.get(target);
		if (!start || !(target instanceof HTMLElement) || leave.signal.aborted) return;
		target.setAttribute("aria-busy", "true");
		try {
			let cleanup: ReturnType<Start>;
			if (NO_AUDIO.includes(start)) {
				cleanup = (start as typeof delayFigure)(target);
			} else {
				const speech = await loadSpeech();
				if (leave.signal.aborted) return;
				cleanup = start(target, speech, leave.signal);
			}
			if (typeof cleanup === "function") {
				leave.signal.addEventListener("abort", cleanup, { once: true });
			}
		} catch (error) {
			if (!leave.signal.aborted) {
				console.error(target.id, error);
				target.append(
					h(
						"p",
						{ role: "alert" },
						"This figure could not start. It needs a browser that can decode audio and run JavaScript modules.",
					),
				);
			}
		} finally {
			target.setAttribute("aria-busy", "false");
		}
	}
	return () => {
		observer.disconnect();
		leave.abort();
		closeCanvases();
	};
}
