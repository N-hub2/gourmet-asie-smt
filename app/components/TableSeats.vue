<script setup lang="ts">
import { floorTable } from '#shared/restaurant/floor-plan'
const props = defineProps<{ name: string }>()
const place = computed(() => floorTable(props.name))
</script>
<template>
  <span v-if="place" class="table-note"><template v-if="place.sector">{{ place.sector }} · </template>{{ place.capacity }} places max. · {{ place.seating }}</span>
</template>
