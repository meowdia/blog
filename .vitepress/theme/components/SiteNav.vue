<script setup lang="ts">
import { discordUrl, githubUrl } from '../../profile'
</script>

<template>
	<nav class="wrap masthead" aria-label="Main">
		<a class="brand" href="/" aria-label="Meowdia blog home">
			<img src="/logo.svg" alt="" />
			<span>.blog</span>
		</a>
		<div class="nav-links">
			<a href="https://github.com/orgs/meowdia/repositories">Projects</a>
			<a :href="discordUrl">Community</a>
			<a href="/feed.xml">RSS</a>
			<a class="github" :href="githubUrl">GitHub</a>
		</div>
	</nav>
</template>
