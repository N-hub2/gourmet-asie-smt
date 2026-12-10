<script setup lang="ts">
import type { TableOverview } from '../../shared/types/management-read'
import { groupByZone } from '#shared/restaurant/floor-plan'
type Table = TableOverview['tables'][number]
const props = defineProps<{ tables: Table[] }>()
defineSlots<{ default(slot: { table: Table }): unknown }>()
const groups = computed(() => groupByZone(props.tables))
// Remembered while the app stays open, so staff return to their own zone after an order.
const chosen = useState('table-zone', () => '')
const zone = computed(() => groups.value.some(group => group.key === chosen.value) ? chosen.value : '')
const visible = computed(() => zone.value ? groups.value.filter(group => group.key === zone.value) : groups.value)
// Alerts of a hidden zone stay visible on its button.
const alerts = (tables: Table[]) => tables.filter(table => table.active && table.needsReview).length
</script>
<template>
  <div>
    <div v-if="groups.length > 1" class="zone-filter" role="group" aria-label="Filtrer par zone">
      <button class="secondary-button" :aria-pressed="!zone" @click="chosen = ''">Toutes</button>
      <button v-for="group in groups" :key="group.key" class="secondary-button" :aria-pressed="zone === group.key" @click="chosen = group.key">{{ group.title }}<span v-if="alerts(group.tables)" class="ml-2"><span aria-hidden="true">⚠ {{ alerts(group.tables) }}</span><span class="sr-only">, {{ alerts(group.tables) }} table(s) à vérifier</span></span></button>
    </div>
    <template v-for="group in visible" :key="group.key">
      <h3 v-if="groups.length > 1" class="zone-title">{{ group.title }}</h3>
      <div class="table-grid"><template v-for="table in group.tables" :key="table.tableId"><slot :table="table" /></template></div>
    </template>
  </div>
</template>
