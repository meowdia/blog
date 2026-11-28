<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps<{ caption: string; peek?: boolean }>()
const height = computed(() => (props.peek ? 140 : 176))
const face = ref<SVGSVGElement>()
const gaze = ref('translate(0 0)')
const highFives = ref(0)
let reactionTimer: number | undefined
let pointer: { x: number; y: number } | undefined
let frame = 0

function highFive() {
	highFives.value++
	window.clearTimeout(reactionTimer)
	reactionTimer = window.setTimeout(() => {
		highFives.value = 0
	}, 1500)
}

function updateGaze() {
	frame = 0
	if (!face.value || !pointer) return
	const rect = face.value.getBoundingClientRect()
	const eyeY = props.peek ? 89 : 93
	const dx = pointer.x - (rect.left + rect.width / 2)
	const dy = pointer.y - (rect.top + (rect.height * eyeY) / height.value)
	// Keep the pupils inside the fixed eye shapes at every viewing angle.
	const scale = 3.2 / Math.max(180, Math.hypot(dx, dy))
	gaze.value = `translate(${(dx * scale).toFixed(2)} ${(dy * scale).toFixed(2)})`
}

function scheduleUpdate() {
	if (pointer && !frame) frame = requestAnimationFrame(updateGaze)
}

function follow(event: PointerEvent) {
	if (event.pointerType === 'touch') return
	pointer = { x: event.clientX, y: event.clientY }
	scheduleUpdate()
}

function rest() {
	pointer = undefined
	gaze.value = 'translate(0 0)'
	cancelAnimationFrame(frame)
	frame = 0
}

onMounted(() => {
	document.addEventListener('pointermove', follow, { passive: true })
	document.documentElement.addEventListener('pointerleave', rest)
	window.addEventListener('scroll', scheduleUpdate, { passive: true })
	window.addEventListener('resize', scheduleUpdate)
	window.addEventListener('blur', rest)
})

onBeforeUnmount(() => {
	window.clearTimeout(reactionTimer)
	document.removeEventListener('pointermove', follow)
	document.documentElement.removeEventListener('pointerleave', rest)
	window.removeEventListener('scroll', scheduleUpdate)
	window.removeEventListener('resize', scheduleUpdate)
	window.removeEventListener('blur', rest)
	rest()
})
</script>

<template>
	<span class="peeking-cat">
		<span class="cat-caption" aria-hidden="true">
			{{ caption }}
			<svg v-if="!peek" width="62" height="44" viewBox="0 0 62 44" fill="none" aria-hidden="true">
				<path d="M3 8 C22 0 44 8 54 34 M54 34 L42 28 M54 34 L57 21" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
			</svg>
		</span>
		<button type="button" class="cat-button" aria-label="High-five the cat" title="High-five the cat" @click="highFive">
			<svg ref="face" class="face" :viewBox="`0 0 260 ${height}`" width="260" :height="height" aria-hidden="true">
				<svg width="260" :height="peek ? 116 : 150" aria-hidden="true">
					<use href="/art/reviewer.svg#head" />
					<use href="/art/reviewer.svg#ears" />
					<g :fill="highFives ? 'var(--lavender)' : 'var(--pale-lavender)'">
						<ellipse cx="74" cy="104" rx="10" ry="4" />
						<ellipse cx="187" cy="104" rx="10" ry="4" />
					</g>
					<g class="blink">
						<use href="/art/reviewer.svg#eye-rims" :y="peek ? -4 : 0" />
						<g class="gaze" :transform="gaze">
							<use href="/art/reviewer.svg#eyes" :y="peek ? -4 : 0" />
						</g>
					</g>
					<use href="/art/reviewer.svg#muzzle" :y="peek ? -7 : 0" />
				</svg>
				<use href="/art/reviewer.svg#paw" :x="peek ? 20 : 28" :y="peek ? 94 : 128" />
				<g :transform="peek ? 'translate(192 94)' : 'translate(184 128)'">
					<use
						:key="highFives"
						:class="{ 'high-five-paw': highFives }"
						:href="highFives ? '/art/reviewer.svg#palm' : '/art/reviewer.svg#paw'"
					/>
				</g>
			</svg>
		</button>
		<span class="sr-only" role="status">{{ highFives ? 'The cat high-fives you.' : '' }}</span>
	</span>
</template>

<style scoped>
.peeking-cat {
	position: absolute;
	z-index: 2;
	right: var(--cat-inset, clamp(1rem, 5%, 4rem));
	bottom: calc(100% - 1.125rem);
	width: var(--cat-width, clamp(7rem, 13vw, 12.5rem));
	pointer-events: none;
	user-select: none;
}
.cat-button {
	display: block;
	width: 100%;
	padding: 0;
	border: 0;
	border-radius: 1rem;
	background: transparent;
	pointer-events: auto;
	touch-action: manipulation;
	cursor: pointer;
}
.cat-button:focus-visible {
	outline: 3px solid var(--lavender);
	outline-offset: 2px;
}
.face {
	display: block;
	width: 100%;
	height: auto;
}
.cat-caption {
	position: absolute;
	top: 22%;
	right: calc(100% + 0.5rem);
	display: flex;
	gap: 0.375rem;
	color: var(--lavender);
	font: 600 clamp(1.375rem, 2vw, 1.75rem) / 1 Caveat, cursive;
	white-space: nowrap;
	transform: rotate(-5deg);
}
.cat-caption svg {
	width: clamp(2rem, 4vw, 3.875rem);
	height: auto;
	margin-top: 0.5rem;
}
.high-five-paw {
	transform-box: fill-box;
	transform-origin: center bottom;
	transform: translateY(-24px) rotate(-12deg);
}
.sr-only {
	position: absolute;
	width: 1px;
	height: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}

@media (max-width: 47.5rem) {
	.cat-caption { display: none; }
}

@media (prefers-reduced-motion: no-preference) {
	.high-five-paw {
		animation: high-five 0.95s ease-in-out both;
	}
	@keyframes high-five {
		0%, 100% { transform: none; }
		30% { transform: translateY(-35px) rotate(-18deg) scale(1.2); }
		52% { transform: translateY(-32px) rotate(14deg) scale(1.16); }
		75% { transform: translateY(-26px) rotate(-8deg) scale(1.1); }
	}
	.blink {
		transform-box: fill-box;
		transform-origin: center;
		animation: blink 6s infinite;
	}
	@keyframes blink {
		0%, 94%, 100% { transform: scaleY(1); }
		96.5% { transform: scaleY(0.08); }
	}
}
</style>
