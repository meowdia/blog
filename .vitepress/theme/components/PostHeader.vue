<script setup lang="ts">
import { useData } from 'vitepress'
import { computed } from 'vue'
import PostMeta from './PostMeta.vue'

const { frontmatter } = useData()
const tags = computed(() => {
	const value = frontmatter.value.tags
	return Array.isArray(value) ? value.join(', ') : value
})
</script>

<template>
	<header class="post-header">
		<PostMeta :topic="frontmatter.topic" :owner="frontmatter.owner" :date="frontmatter.date" />
		<h1>{{ frontmatter.title }}</h1>
		<p v-if="frontmatter.author" class="byline">
			<img src="/favicon.svg" width="36" height="36" alt="" />
			{{ frontmatter.author }}
		</p>
		<p v-if="tags" class="tags">Filed under {{ tags }}</p>
	</header>
	<aside v-if="frontmatter.headerNote" class="margin-note">{{ frontmatter.headerNote }}</aside>
	<figure v-if="frontmatter.image" class="article-cover">
		<img :src="frontmatter.image" :alt="frontmatter.imageAlt ?? ''" />
		<figcaption v-if="frontmatter.caption">{{ frontmatter.caption }}</figcaption>
	</figure>
</template>
