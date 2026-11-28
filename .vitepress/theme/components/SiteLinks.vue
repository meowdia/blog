<script setup lang="ts">
import { profile } from '../../profile'
</script>

<template>
	<nav class="nav-links" aria-label="Footer">
		<a v-for="link in profile.links" :key="link.url" :href="link.url">{{ link.label }}</a>
		<a href="/feed.xml">RSS</a>
	</nav>
</template>
