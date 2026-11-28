<script setup lang="ts">
import { formatDate } from '../date'

defineProps<{ date?: string; topic?: string; owner?: string }>()
</script>

<template>
	<p v-if="date || topic || owner" class="post-meta">
		<span v-if="topic">m={{ topic }}</span>
		<span v-if="owner">o={{ owner }}</span>
		<time v-if="date" :datetime="date">t={{ formatDate(date) }}</time>
	</p>
</template>
