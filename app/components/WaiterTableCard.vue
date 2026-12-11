<script setup lang="ts">
import type { TableOverview } from '../../shared/types/management-read'
import { floorTable } from '#shared/restaurant/floor-plan'
import { euro } from '../lib/waiter-orders'
const props = defineProps<{ table: TableOverview['tables'][number]; disabled: boolean }>()
defineEmits<{ select: [] }>()
const icon = { Libre: '✓', Occupée: '●', 'À vérifier': '⚠' }
const place = computed(() => floorTable(props.table.tableName))
</script>
<template>
  <button class="table-card" :class="{ 'table-inactive': !table.active, 'table-free': table.active && table.displayStatus === 'Libre', 'table-occupied': table.active && table.displayStatus === 'Occupée', 'table-review': table.active && table.needsReview }" :disabled="disabled || !table.active" :aria-label="`${table.tableName} — ${table.active ? table.displayStatus : 'Indisponible'}`" @click="$emit('select')">
    <span class="table-card-top"><strong>{{ table.tableName }}</strong><span aria-hidden="true">{{ table.active ? icon[table.displayStatus] : '⊘' }}</span></span>
    <span class="status-label">{{ table.active ? table.displayStatus : 'Indisponible' }}</span>
    <span class="table-note">{{ table.totalCents ? euro(table.totalCents) : place ? `${place.capacity} places` : '' }}</span>
  </button>
</template>
