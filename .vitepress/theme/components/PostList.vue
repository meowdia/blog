<script setup lang="ts">
import type { Post } from '../../../posts/posts.data'
import PostMeta from './PostMeta.vue'

defineProps<{ posts: Post[] }>()
</script>

<template>
	<section v-if="posts.length" class="cards" aria-label="Recent posts">
		<a
			v-for="post in posts"
			:key="post.url"
			class="card"
			:href="post.url"
			:aria-label="post.title"
		>
			<img v-if="post.image" :src="post.image" alt="" loading="lazy" />
			<div class="card-copy">
				<PostMeta :topic="post.topic" :date="post.date" />
				<h2>{{ post.title }}</h2>
				<p v-if="post.description" class="card-summary">{{ post.description }}</p>
				<span class="card-action" aria-hidden="true">
					{{ post.external ? 'Read original ↗' : 'Read post' }}
				</span>
			</div>
		</a>
	</section>
</template>
