<script setup lang="ts">
import type { Post } from '../../../posts/posts.data'
import { profile } from '../../profile'
import PeekingCat from './PeekingCat.vue'
import PostMeta from './PostMeta.vue'

defineProps<{ post?: Post }>()
</script>

<template>
	<section v-if="post" class="wrap feature">
		<a class="feature-copy" :href="post.url" aria-labelledby="featured-title">
			<PostMeta :owner="post.owner" :date="post.date" />
			<h1 id="featured-title">{{ post.title }}</h1>
			<p v-if="post.description" class="feature-summary">{{ post.description }}</p>
			<span class="feature-action">{{ post.external ? 'Read original ↗' : 'Read the post' }}</span>
		</a>
		<figure class="feature-cover">
			<PeekingCat caption="reviews every PR" />
			<img class="cover" :src="post.image ?? '/art/hello-world.svg'" alt="" />
			<figcaption v-if="!post.external">{{ post.url.split('/').at(-1) }}.md</figcaption>
		</figure>
	</section>
	<div v-else class="wrap">
		<h1>Meowdia blog</h1>
		<p>{{ profile.bio }}</p>
	</div>
</template>
